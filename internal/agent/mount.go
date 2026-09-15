package agent

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// fstabPath is the table a mount is persisted in. A variable so the converge -
// the parsing and the one-line rewrite, which is the part worth being sure about
// - is testable without touching the host's real /etc/fstab.
var fstabPath = "/etc/fstab"

// defaultFstabFsType is what an entry declares when the document did not. `auto`
// is what the runtime mount already does when no `-t` is given (libblkid probes
// the device), so the boot behaves the way the converge did rather than the
// resource quietly meaning two different things at two different times.
const defaultFstabFsType = "auto"

// defaultFstabOptions is fstab's own word for "no options", and the field is not
// allowed to be empty.
const defaultFstabOptions = "defaults"

// applyMountResource ensures a filesystem is mounted (or not) at the mount
// point. It checks the current state first so a converge is idempotent.
//
// With `persist = true` the entry in /etc/fstab is converged alongside the
// running mount. Without it the resource reported converged on a host that would
// boot without the filesystem - konfig's own report disagreeing with the host as
// soon as it restarted, and the runtime check could never notice, because it
// reads exactly what the resource just did.
//
// fstab is a file with a format that predates konfig and holds entries konfig
// knows nothing about - the root filesystem, swap, whatever an image builder put
// there - so the resource owns **one line**: the entry whose mount point is the
// one it declares, since that is fstab's own unique key (nothing else can be
// mounted there). Every other byte of the file is carried through untouched.
// Rewriting the file from the declared state would be the apk mistake from
// `pkgrepo`, except the blast radius is a host that does not boot.
//
// Required whether or not the filesystem happens to be mounted already: the
// fstab entry names the device, so "it is mounted, so we need not know what
// from" stopped being true once the entry had to be written. The fstab
// entry may already be written, so the change is reported rather than
// disowned: the report says what moved, the error says what did not.
//
// When the runtime half fails the fstab half is folded into the error text
// rather than left in the discarded report. runState throws away the changed
// flag and the message whenever err is non-nil, so `failed (mount -t ext4
// /dev/sdb /data: exit status 32)` was the whole story - with no hint that the
// host would now try to mount it at next boot. The dangerous half was the
// invisible one. systemd_unit already reports a partial this way.
func applyMountResource(mount types.Mount, test bool, record changeRecorder) (bool, string, error) {

	if strings.TrimSpace(mount.Name) == "" {
		return false, "", fmt.Errorf("mount resource is missing a mount point")
	}

	ensure := mount.Ensure
	if ensure == "" {
		ensure = "mounted"
	}
	if ensure != "mounted" && ensure != "unmounted" {
		return false, "", fmt.Errorf("mount resource %q has invalid ensure %q", mount.Name, ensure)
	}
	if ensure == "mounted" && mount.Device == "" {
		return false, "", fmt.Errorf("mount resource %q needs a device", mount.Name)
	}

	persisted := false
	if mount.Persist {
		changed, err := convergeFstabEntry(mount, ensure, test)
		if err != nil {
			return false, "", err
		}
		if changed {
			persisted = true
			if ensure == "unmounted" {
				record("fstab", fstabPath, "entry removed")
			} else {
				record("fstab", "", fstabLine(mount))
			}
		}
	}

	runtimeChanged := false
	mounted := isMounted(mount.Name)

	switch {
	case ensure == "mounted" && !mounted:
		runtimeChanged = true
		if !test {
			args := []string{}
			if mount.FsType != "" {
				args = append(args, "-t", mount.FsType)
			}
			if mount.Options != "" {
				args = append(args, "-o", mount.Options)
			}
			args = append(args, mount.Device, mount.Name)
			if err := runCommand("mount", args...); err != nil {
				return persisted, "", withFstabWarning(mount.Name, persisted, err,
					"this host will try to mount it at next boot")
			}
		}
		record("mounted", "", mount.Device)

	case ensure == "mounted" && mounted && mount.Options != "":
		// A filesystem that is mounted with the wrong options is drift, and it
		// used to be invisible.
		//
		// The runtime check keyed on "is this path mounted" alone, so changing
		// `options = "noatime"` to `"ro"` rewrote fstab, reported success, left
		// the running filesystem on the old options, and reported unchanged on
		// every converge after that - because fstab now matched. The drift
		// survived until somebody rebooted. That is the inverse of the problem
		// Persist was added to close: Persist fixed "converged now, wrong after
		// reboot", and this is "wrong now, right after reboot".
		missing, err := missingMountOptions(mount.Name, mount.Options)
		if err != nil {
			return persisted, "", err
		}
		if len(missing) > 0 {
			runtimeChanged = true
			if !test {
				if err := runCommand("mount", "-o", "remount,"+mount.Options, mount.Name); err != nil {
					return persisted, "", withFstabWarning(mount.Name, persisted, err,
						"the new options take effect at next boot")
				}
			}
			record("options", "", strings.Join(missing, ","))
		}

	case ensure == "unmounted" && mounted:
		runtimeChanged = true
		if !test {
			if err := runCommand("umount", mount.Name); err != nil {
				return persisted, "", withFstabWarning(mount.Name, persisted, err,
					"this host will not mount it at next boot")
			}
		}
		record("unmounted", mount.Name, "")
	}

	if !runtimeChanged && !persisted {
		return false, "", nil
	}

	return true, mountMessage(ensure, runtimeChanged, persisted, test), nil
}

// mountMessage names which halves moved. A runtime-only change reports exactly
// what it reported before persistence existed, so a document that does not ask
// to persist reads the same; anything involving fstab says so, because "the
// filesystem is mounted and the table does not know about it" is the case an
// operator cannot tell from "changed".
func mountMessage(ensure string, runtimeChanged, persisted, test bool) string {

	verb, past := "mount", "mounted"
	entry, wouldEntry := "wrote the fstab entry", "write the fstab entry"
	if ensure == "unmounted" {
		verb, past = "unmount", "unmounted"
		entry, wouldEntry = "removed the fstab entry", "remove the fstab entry"
	}

	if !persisted {
		if test && runtimeChanged {
			return "would " + verb
		}
		return ""
	}

	switch {
	case test && runtimeChanged:
		return "would " + verb + " and " + wouldEntry
	case test:
		return "would " + wouldEntry
	case runtimeChanged:
		return past + ", " + entry
	default:
		return entry
	}
}

// convergeFstabEntry converges the one /etc/fstab line this resource owns.
//
// The write goes through writeFileAtomically rather than the `file` resource,
// for the mode: fstab exists before konfig does, and a resource that declared a
// mode would be taking ownership of a permission it was never asked about. The
// existing mode is carried onto the new inode, and only a file konfig had to
// create from nothing gets one of its own.
func convergeFstabEntry(mount types.Mount, ensure string, test bool) (bool, error) {

	current, err := os.ReadFile(fstabPath)
	if err != nil && !os.IsNotExist(err) {
		return false, err
	}

	updated, changed := reconcileFstab(string(current), mount, ensure)
	if !changed || test {
		return changed, nil
	}

	mode := os.FileMode(0o644)
	if info, err := os.Stat(fstabPath); err == nil {
		mode = info.Mode().Perm()
	}

	if err := os.MkdirAll(filepath.Dir(fstabPath), 0o755); err != nil {
		return false, err
	}

	return true, writeFileAtomically(types.File{Path: fstabPath, Content: updated}, mode)
}

// reconcileFstab returns the table with this resource's entry ensured present or
// absent, and whether it changed. Pure, because the interesting failure is a
// rewrite that loses somebody else's line, and that is only visible by reading
// the whole result.
//
// An entry is this resource's when its mount point matches, which is fstab's own
// uniqueness rule. A comment is never an entry - a commented-out mount is
// somebody's note, not something to rewrite - and a duplicate entry for one
// mount point is collapsed to the declared one, because two lines for one point
// resolve by file order rather than by anything a document said.
//
// Dropped: either the entry is not wanted at all, or it is a second one for
// a mount point that can only have one. A line file ends in a newline. The
// original's own ending is preserved when nothing was appended, so a table
// that never had one does not report a change for gaining one.
func reconcileFstab(current string, mount types.Mount, ensure string) (string, bool) {

	trailing := strings.HasSuffix(current, "\n")

	lines := []string{}
	if body := strings.TrimSuffix(current, "\n"); body != "" {
		lines = strings.Split(body, "\n")
	}

	point := fstabMountPoint(mount.Name)
	desired := fstabLine(mount)

	kept := make([]string, 0, len(lines)+1)
	found := false

	for _, line := range lines {
		if !fstabEntryFor(line, point) {
			kept = append(kept, line)
			continue
		}
		if ensure == "unmounted" || found {
			continue
		}
		kept = append(kept, desired)
		found = true
	}

	appended := false
	if ensure == "mounted" && !found {
		kept = append(kept, desired)
		appended = true
	}

	updated := strings.Join(kept, "\n")
	if updated != "" && (trailing || appended) {
		updated += "\n"
	}

	return updated, updated != current
}

// fstabLine renders the entry: device, mount point, type, options, dump, pass.
//
// dump and pass are both 0. konfig does not manage the root filesystem, and 0 in
// the pass field means "do not fsck at boot", which is the only answer that is
// right for every filesystem the resource can declare - a network mount fscked at
// boot is a host that does not finish booting.
func fstabLine(mount types.Mount) string {

	fields := []string{
		fstabEscape(mount.Device),
		fstabEscape(fstabMountPoint(mount.Name)),
		orFstabDefault(mount.FsType, defaultFstabFsType),
		orFstabDefault(mount.Options, defaultFstabOptions),
		"0",
		"0",
	}

	return strings.Join(fields, " ")
}

func orFstabDefault(value, fallback string) string {
	if strings.TrimSpace(value) == "" {
		return fallback
	}
	return strings.TrimSpace(value)
}

// fstabMountPoint spells the mount point the one way the table will hold it, so
// "/mnt/data/" and "/mnt/data" are one entry rather than two that disagree.
func fstabMountPoint(name string) string {

	cleaned := filepath.Clean(strings.TrimSpace(name))
	if cleaned == "." {
		return name
	}
	return cleaned
}

// fstabEntryFor reports whether a line is the table's entry for this mount point.
func fstabEntryFor(line, point string) bool {

	trimmed := strings.TrimSpace(line)
	if trimmed == "" || strings.HasPrefix(trimmed, "#") {
		return false
	}

	fields := strings.Fields(trimmed)
	return len(fields) >= 2 && fstabUnescape(fields[1]) == point
}

// fstab escapes whitespace in a path as an octal sequence, because its own
// fields are whitespace-separated. A path with a space in it is unusual and
// entirely legal, and the resource has to read the table the way mount does or
// it would fail to recognise its own entry and append a duplicate on every
// converge.
var fstabEscapes = []struct {
	literal, escaped string
}{
	{`\`, `\134`}, // first when escaping, last when unescaping: it escapes the others
	{" ", `\040`},
	{"\t", `\011`},
	{"\n", `\012`},
	{"#", `\043`},
}

func fstabEscape(field string) string {

	for _, pair := range fstabEscapes {
		field = strings.ReplaceAll(field, pair.literal, pair.escaped)
	}
	return field
}

func fstabUnescape(field string) string {

	for index := len(fstabEscapes) - 1; index >= 0; index-- {
		pair := fstabEscapes[index]
		field = strings.ReplaceAll(field, pair.escaped, pair.literal)
	}
	return field
}

// isMounted reports whether anything is mounted at the given path.
func isMounted(path string) bool {

	if commandExists("mountpoint") {
		return probeSucceeds("mountpoint", "-q", path)
	}

	data, err := os.ReadFile("/proc/mounts")
	if err != nil {
		return false
	}
	return mountsContain(string(data), path)
}

// mountsContain reports whether a /proc/mounts listing has an entry mounted at
// path. Split out so the parsing is testable.
// Both sides are normalised the way the fstab half already normalises them.
//
// /proc/mounts escapes exactly as fstab does - \040 for a space, \011 for a tab
// - and this compared the raw field against the raw declaration. A mount point
// with a space in it, or a declaration with a trailing slash, therefore never
// matched its own entry: the resource re-ran `mount` on every converge and
// reported changed, and on a point that was in fact already mounted that either
// errored or stacked a second mount over the first. reconcileFstab was fixed for
// this exact hazard - its comment says so - and the runtime path was not.
// missingMountOptions reports which of the declared options the live mount does
// not carry.
//
// Only the declared ones, and only in that direction. The kernel normalises what
// it is given and adds its own - `rw`, `relatime`, `seclabel`, per-filesystem
// defaults - so comparing the two sets for equality would find a difference on
// every converge and remount forever. Asking "is each thing the document asked
// for actually in effect" is the question the resource exists to answer, and it
// is stable.
//
// `defaults` is skipped: it is fstab shorthand that expands to a set the kernel
// never reports back under that name.
func missingMountOptions(path, declared string) ([]string, error) {

	data, err := os.ReadFile("/proc/mounts")
	if err != nil {
		// No /proc/mounts is not drift. A host konfig cannot read the mount table
		// on - a container, darwin - has nothing to say about options either way,
		// and failing the resource here would fail every mount resource on it.
		return nil, nil
	}

	live := map[string]bool{}
	want := fstabMountPoint(path)
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 4 || fstabMountPoint(fstabUnescape(fields[1])) != want {
			continue
		}
		for _, option := range strings.Split(fields[3], ",") {
			live[strings.TrimSpace(option)] = true
		}
	}
	if len(live) == 0 {
		return nil, nil
	}

	missing := []string{}
	for _, option := range strings.Split(declared, ",") {
		option = strings.TrimSpace(option)
		if option == "" || option == "defaults" {
			continue
		}
		if !live[option] {
			missing = append(missing, option)
		}
	}
	return missing, nil
}

func mountsContain(mounts, path string) bool {

	want := fstabMountPoint(path)

	for _, line := range strings.Split(mounts, "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 2 && fstabMountPoint(fstabUnescape(fields[1])) == want {
			return true
		}
	}
	return false
}

// withFstabWarning appends what already landed on disk to an error about what
// did not.
//
// The runner discards a resource's changed flag and message whenever the error
// is non-nil, which is right for a resource that did nothing and wrong for one
// that did half. Folding the surviving half into the error is how systemd_unit
// handles the same problem, and it puts the part with a reboot behind it where
// an operator will actually read it.
func withFstabWarning(name string, persisted bool, err error, consequence string) error {

	if !persisted {
		return fmt.Errorf("mount resource %q: %w", name, err)
	}

	return fmt.Errorf("mount resource %q: %w (the fstab entry was already written, so %s)",
		name, err, consequence)
}
