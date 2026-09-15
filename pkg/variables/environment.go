package variables

import (
	"log/slog"
	"os"
	"strconv"
	"strings"
	"time"
)

// Readers for the environment knobs a deployment is configured with.
//
// Every one of these exists because the same three-line shape was written by
// hand at each call site, and most of those copies swallowed the parse error:
//
//	if days, err := strconv.Atoi(os.Getenv("RETENTION_DAYS")); err == nil {
//		deployment.RetentionDays = days
//	}
//
// A typo there is not a startup failure and not a warning - it is silence, and
// the default quietly stands. `RETENTION_DAYS=90d` left retention off forever
// and nothing said so; `DRIFT_INTERVAL=5m` silently meant five minutes only
// because the default happened to be the same number. An operator who sets a
// knob and sees no complaint has every reason to believe it took effect.
//
// So each reader here falls back *and says so*, at warn, naming the variable,
// the value it could not use, and what it is using instead. That is the pattern
// poolSize already used for DATABASE_MAX_CONNS; this generalises it rather than
// inventing anything.
//
// Unset is not a mistake and is never logged: a deployment that configures
// nothing is the normal one.

// Int reads an integer variable, falling back to fallback when it is unset,
// unparseable, or below minimum.
//
// The minimum is part of the contract rather than a caller-side check, because
// the values these configure are all counts and durations where zero or negative
// means something surprising - a retention of -1 disables pruning, an expiry of
// -1 issues already-expired sessions - and "surprising" is exactly what a typo
// should not be able to reach.
func Int(name string, fallback, minimum int) int {

	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return fallback
	}

	value, err := strconv.Atoi(raw)
	if err != nil || value < minimum {
		slog.Warn("ignoring an unusable environment value",
			slog.String("variable", name),
			slog.String("value", raw),
			slog.Int("using", fallback),
			slog.Int("minimum", minimum))
		return fallback
	}

	return value
}

// Int64 is Int for the one id-shaped variable that needs the wider type.
func Int64(name string, fallback, minimum int64) int64 {

	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return fallback
	}

	value, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || value < minimum {
		slog.Warn("ignoring an unusable environment value",
			slog.String("variable", name),
			slog.String("value", raw),
			slog.Int64("using", fallback))
		return fallback
	}

	return value
}

// Seconds reads a whole-number-of-seconds variable as a duration.
//
// Seconds rather than a Go duration string because that is what these variables
// already meant and changing it would break every existing deployment silently -
// the worst kind of change, since `DRIFT_INTERVAL=300` is valid under both
// readings and means five minutes under one and five *minutes* of nanoseconds
// under the other. A suffixed value is rejected with the warning above, which at
// least tells an operator who tried `5m` that it did not take.
func Seconds(name string, fallback time.Duration, minimum time.Duration) time.Duration {

	raw := strings.TrimSpace(os.Getenv(name))
	if raw == "" {
		return fallback
	}

	value, err := strconv.Atoi(raw)
	if err != nil {
		slog.Warn("ignoring an unusable environment value; it is a whole number of seconds",
			slog.String("variable", name),
			slog.String("value", raw),
			slog.Duration("using", fallback))
		return fallback
	}

	parsed := time.Duration(value) * time.Second
	if parsed < minimum {
		slog.Warn("ignoring an out-of-range environment value",
			slog.String("variable", name),
			slog.String("value", raw),
			slog.Duration("using", fallback),
			slog.Duration("minimum", minimum))
		return fallback
	}

	return parsed
}

// Truthy reads a boolean variable.
//
// One spelling of "yes" across the whole product, which it did not have: the
// advisories and patch-facts flags accepted 1/true/yes/on case-insensitively
// while CONVERGE_ON_SYNC was `!= "false"` - so `CONVERGE_ON_SYNC=False`, `0`,
// `no` and `off` all meant *true*, which is the opposite of what anybody writing
// them intended. A value that is neither truthy nor falsey is a typo and is
// warned about rather than quietly picking a side.
func Truthy(name string, fallback bool) bool {

	raw := strings.ToLower(strings.TrimSpace(os.Getenv(name)))
	if raw == "" {
		return fallback
	}

	switch raw {
	case "1", "true", "yes", "on":
		return true
	case "0", "false", "no", "off":
		return false
	}

	slog.Warn("ignoring an unusable environment value; it is a boolean",
		slog.String("variable", name),
		slog.String("value", raw),
		slog.Bool("using", fallback))
	return fallback
}
