package saltimport

import (
	"fmt"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// stateCall is one `module.function` under a state id, with its arguments.
type stateCall struct {
	function string
	args     map[string]string
	// lists holds arguments that are lists rather than scalars: requisites, and
	// things like authorized_keys.
	lists map[string][]string
	// requisites are the `- require: [- pkg: nginx]` entries, already rendered
	// as konfig ids.
	requisites map[string][]string
}

type state struct {
	id    string
	calls []stateCall
}

// topLevelStates walks the SLS document in order. Order is worth preserving: a
// state tree reads the way its author wrote it, and konfig orders by requisite
// anyway, so nothing depends on it but a human.
func topLevelStates(document *yaml.Node) []state {

	if document.Kind != yaml.DocumentNode || len(document.Content) == 0 {
		return nil
	}
	root := document.Content[0]
	if root.Kind != yaml.MappingNode {
		return nil
	}

	states := []state{}
	for i := 0; i+1 < len(root.Content); i += 2 {
		id := root.Content[i].Value
		body := root.Content[i+1]

		// `include:` is a list, not a state. konfig's equivalent is a profile
		// including a module, which is a manifest decision rather than a
		// document one, so it is noted by the caller and skipped here.
		if body.Kind != yaml.MappingNode {
			continue
		}

		current := state{id: id}
		for j := 0; j+1 < len(body.Content); j += 2 {
			function := body.Content[j].Value
			if !strings.Contains(function, ".") {
				continue
			}
			current.calls = append(current.calls, parseCall(function, body.Content[j+1]))
		}
		if len(current.calls) > 0 {
			states = append(states, current)
		}
	}
	return states
}

// parseCall reads the argument list under a `module.function` key. SLS writes it
// as a list of single-key mappings, which is why this is not just a map decode.
func parseCall(function string, node *yaml.Node) stateCall {

	call := stateCall{
		function:   function,
		args:       map[string]string{},
		lists:      map[string][]string{},
		requisites: map[string][]string{},
	}
	if node.Kind != yaml.SequenceNode {
		return call
	}

	for _, entry := range node.Content {
		if entry.Kind != yaml.MappingNode || len(entry.Content) < 2 {
			continue
		}
		key := entry.Content[0].Value
		value := entry.Content[1]

		switch key {
		case "require", "watch", "onchanges", "onfail":
			call.requisites[key] = requisiteIds(value)
		default:
			switch value.Kind {
			case yaml.ScalarNode:
				call.args[key] = value.Value
			case yaml.SequenceNode:
				items := make([]string, 0, len(value.Content))
				for _, item := range value.Content {
					if item.Kind == yaml.ScalarNode {
						items = append(items, item.Value)
					}
				}
				call.lists[key] = items
			}
		}
	}
	return call
}

// requisiteIds turns salt's `- pkg: nginx` into konfig's `package.nginx`.
func requisiteIds(node *yaml.Node) []string {

	ids := []string{}
	if node.Kind != yaml.SequenceNode {
		return ids
	}

	for _, entry := range node.Content {
		if entry.Kind != yaml.MappingNode || len(entry.Content) < 2 {
			continue
		}
		kind := requisiteKind(entry.Content[0].Value)
		name := saltName(entry.Content[1].Value)
		if kind == "" || name == "" {
			continue
		}
		ids = append(ids, kind+"."+name)
	}
	return ids
}

// requisiteKind maps a salt module name to konfig's resource kind.
func requisiteKind(module string) string {
	switch module {
	case "pkg":
		return "package"
	case "service":
		return "service"
	case "file":
		return "file"
	case "cmd":
		return "command"
	case "user":
		return "user"
	case "group":
		return "group"
	case "cron":
		return "cron"
	case "git":
		return "git"
	case "archive":
		return "archive"
	case "mount":
		return "mount"
	case "sysctl":
		return "sysctl"
	default:
		return ""
	}
}

// translateState converts one state call into an HCL block, or reports that
// konfig has no equivalent.
func translateState(id string, call stateCall) (string, bool) {

	// The state id doubles as the resource name when the call does not name one,
	// which is salt's own convention. The fallback is chosen *before* sanitising:
	// saltName never returns empty, so testing its output for empty would make
	// the id fallback unreachable and label everything "unnamed".
	raw := call.args["name"]
	if raw == "" {
		raw = id
	}
	name := saltName(raw)

	switch call.function {
	case "pkg.installed", "pkg.latest":
		return block("package", name, call, kv{key: "ensure", value: "present"}, kv{key: "version", value: call.args["version"]}), true
	case "pkg.removed", "pkg.purged":
		return block("package", name, call, kv{key: "ensure", value: "absent"}), true

	case "service.running":
		fields := []kv{{key: "ensure", value: "running"}}
		if enabled, ok := call.args["enable"]; ok {
			fields = append(fields, kv{key: "enabled", value: strings.ToLower(enabled), raw: rawValue})
		}
		return block("service", name, call, fields...), true
	case "service.dead":
		return block("service", name, call, kv{key: "ensure", value: "stopped"}), true

	case "file.managed":
		fields := []kv{{key: "path", value: pathOf(id, call)}}
		// salt:// content becomes a file-store artifact, which is the same idea
		// under a different scheme - but the bytes still have to be copied into
		// the repo's files/ directory, which is real migration work and is
		// reported rather than assumed (see sourceNote).
		if source, ok := call.args["source"]; ok {
			fields = append(fields, kv{key: "source", value: "konfig://" + strings.TrimPrefix(strings.TrimPrefix(source, "salt://"), "/")})
		}
		if contents, ok := call.args["contents"]; ok {
			fields = append(fields, kv{key: "content", value: contents})
		}
		fields = append(fields,
			kv{key: "mode", value: call.args["mode"]},
			kv{key: "owner", value: call.args["user"]},
			kv{key: "group", value: call.args["group"]})
		return block("file", name, call, fields...), true
	case "file.directory":
		return block("file", name, call,
			kv{key: "path", value: pathOf(id, call)}, kv{key: "ensure", value: "directory"},
			kv{key: "mode", value: call.args["mode"]}, kv{key: "owner", value: call.args["user"]}, kv{key: "group", value: call.args["group"]}), true
	case "file.absent":
		return block("file", name, call, kv{key: "path", value: pathOf(id, call)}, kv{key: "ensure", value: "absent"}), true
	case "file.symlink":
		return block("file", name, call,
			kv{key: "path", value: pathOf(id, call)}, kv{key: "ensure", value: "symlink"}, kv{key: "content", value: call.args["target"]}), true
	case "file.line":
		return block("line_in_file", name, call,
			kv{key: "path", value: pathOf(id, call)}, kv{key: "line", value: call.args["content"]},
			kv{key: "regexp", value: call.args["match"]}), true
	case "file.blockreplace":
		return block("block_in_file", name, call,
			kv{key: "path", value: pathOf(id, call)}, kv{key: "block", value: call.args["content"]},
			kv{key: "marker", value: call.args["marker_start"]}), true

	case "cmd.run", "cmd.script":
		return block("command", name, call,
			kv{key: "run", value: firstOf(call.args["name"], id)},
			kv{key: "creates", value: call.args["creates"]},
			kv{key: "unless", value: call.args["unless"]},
			kv{key: "only_if", value: call.args["onlyif"]}), true

	case "user.present":
		fields := []kv{
			{key: "ensure", value: "present"},
			{key: "uid", value: call.args["uid"]},
			{key: "gid", value: call.args["gid"]},
			{key: "shell", value: call.args["shell"]},
			{key: "home", value: call.args["home"]},
		}
		if keys := call.lists["ssh_keys"]; len(keys) > 0 {
			fields = append(fields, kv{key: "authorized_keys", value: hclList(keys), raw: rawValue})
		}
		return block("user", name, call, fields...), true
	case "user.absent":
		return block("user", name, call, kv{key: "ensure", value: "absent"}), true
	case "group.present":
		return block("group", name, call, kv{key: "ensure", value: "present"}, kv{key: "gid", value: call.args["gid"]}), true
	case "group.absent":
		return block("group", name, call, kv{key: "ensure", value: "absent"}), true

	case "cron.present":
		return block("cron", name, call,
			kv{key: "ensure", value: "present"},
			kv{key: "command", value: firstOf(call.args["name"], id)},
			kv{key: "schedule", value: cronSchedule(call)},
			kv{key: "user", value: call.args["user"]}), true
	case "cron.absent":
		return block("cron", name, call, kv{key: "ensure", value: "absent"}, kv{key: "command", value: firstOf(call.args["name"], id)}), true

	case "git.latest":
		return block("git", name, call,
			kv{key: "repository", value: firstOf(call.args["name"], id)},
			kv{key: "path", value: call.args["target"]},
			kv{key: "revision", value: call.args["rev"]}), true

	case "archive.extracted":
		return block("archive", name, call,
			kv{key: "source", value: call.args["source"]},
			kv{key: "path", value: pathOf(id, call)},
			kv{key: "sha256", value: strings.TrimPrefix(call.args["source_hash"], "sha256=")},
			kv{key: "creates", value: call.args["creates"]}), true

	case "mount.mounted":
		return block("mount", name, call,
			kv{key: "device", value: call.args["device"]},
			kv{key: "fs_type", value: call.args["fstype"]},
			kv{key: "options", value: call.args["opts"]},
			kv{key: "ensure", value: "mounted"}), true

	case "sysctl.present":
		return block("sysctl", name, call, kv{key: "value", value: call.args["value"]}), true

	case "kmod.present":
		return block("kernel_module", name, call, kv{key: "ensure", value: "present"}), true
	}

	return "", false
}

// cronSchedule assembles konfig's single cron expression from salt's five
// separate fields, defaulting each the way crontab does.
func cronSchedule(call stateCall) string {
	field := func(key string) string {
		if value, ok := call.args[key]; ok && value != "" {
			return value
		}
		return "*"
	}
	return strings.Join([]string{
		field("minute"), field("hour"), field("daymonth"), field("month"), field("dayweek"),
	}, " ")
}

// pathOf is salt's convention that a file state's id is its path when no name is
// given.
func pathOf(id string, call stateCall) string {
	return firstOf(call.args["name"], id)
}

func firstOf(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
}

// rawValue marks a field whose value is already HCL (a bool, a list) and must
// not be quoted.
const rawValue = "raw"

type kv struct {
	key   string
	value string
	raw   string
}

// block renders one HCL resource, dropping empty fields and appending the
// requisites the state declared.
func block(kind, name string, call stateCall, fields ...kv) string {

	out := &strings.Builder{}
	fmt.Fprintf(out, "%s %q {\n", kind, name)

	for _, field := range fields {
		if field.value == "" {
			continue
		}
		if field.raw == rawValue {
			fmt.Fprintf(out, "  %-8s = %s\n", field.key, field.value)
			continue
		}
		fmt.Fprintf(out, "  %-8s = %q\n", field.key, field.value)
	}

	// Requisites in a stable order, so re-running the importer produces the same
	// file rather than a diff.
	kinds := make([]string, 0, len(call.requisites))
	for requisite := range call.requisites {
		kinds = append(kinds, requisite)
	}
	sort.Strings(kinds)
	for _, requisite := range kinds {
		ids := call.requisites[requisite]
		if len(ids) == 0 {
			continue
		}
		// salt spells them onchanges/onfail; konfig spells them with underscores.
		key := requisite
		switch requisite {
		case "onchanges":
			key = "on_changes"
		case "onfail":
			key = "on_fail"
		}
		fmt.Fprintf(out, "  %-8s = [%s]\n", key, strings.Join(ids, ", "))
	}

	out.WriteString("}")
	return out.String()
}

// hclList renders a string list as an HCL literal.
func hclList(items []string) string {
	quoted := make([]string, 0, len(items))
	for _, item := range items {
		quoted = append(quoted, fmt.Sprintf("%q", item))
	}
	return "[" + strings.Join(quoted, ", ") + "]"
}
