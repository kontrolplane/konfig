package cli

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
)

// Exit codes a script can branch on.
//
// Phase 2 claimed `-o json` everywhere and an ergonomic CLI, but the two things
// a script actually reads - the exit status and the output shape - could not be
// trusted: `konfig test` treated a task that failed on the host as success,
// `konfig run` printed "3/5 returned" and exited 0 when every agent failed, and
// a wrong flag exited 1 exactly like a real failure. One convention, applied
// uniformly:
//
//	0  everything asked for succeeded
//	1  the work ran and something failed (a failed resource, a failed agent,
//	   a partial fan-out)
//	2  the command line was wrong
//	3  the controlplane could not be reached or refused the session
//	4  the command ran correctly and found a difference
//
// 4 exists because a gate's finding is not a failure, and collapsing the two
// made the gate unreliable. `konfig plan` returned 1 for "something would
// change", and do() returns 1 for every non-2xx - so a ref that will not check
// out, an organisation with no git source and a controlplane that panicked were
// all indistinguishable from drift. The repository's own CI action worked around
// it by grepping the human headline out of the report, which made a gate's
// correctness depend on a format string in printPlan.
const (
	exitOK          = 0
	exitFailed      = 1
	exitUsage       = 2
	exitUnreachable = 3
	exitDifference  = 4
)

// exitError carries the status the process should end with. Its message is
// printed the same way any other error is; only the code differs.
type exitError struct {
	code int
	err  error
}

func (e exitError) Error() string { return e.err.Error() }
func (e exitError) Unwrap() error { return e.err }

// exitCodeFor reports the status an error should end the process with,
// defaulting to 1 so an error nobody classified still fails.
func exitCodeFor(err error) int {
	if err == nil {
		return exitOK
	}
	var coded exitError
	if errors.As(err, &coded) {
		return coded.code
	}
	return exitFailed
}

// usageErrorf is a mistake in the command line: the caller can fix it by typing
// something different, which is what separates it from a failure.
func usageErrorf(format string, args ...interface{}) error {
	return exitError{code: exitUsage, err: fmt.Errorf(format, args...)}
}

// failedErrorf is work that ran and did not succeed.
func failedErrorf(format string, args ...interface{}) error {
	return exitError{code: exitFailed, err: fmt.Errorf(format, args...)}
}

// differenceErrorf is a gate's finding rather than a failure: the work ran
// correctly and the answer is "yes, this differs". Separate from failedErrorf
// so a caller can tell drift from a controlplane that never answered.
func differenceErrorf(format string, args ...interface{}) error {
	return exitError{code: exitDifference, err: fmt.Errorf(format, args...)}
}

// unreachable wraps a transport or session failure, adding the hint that names
// the fix. A CLI that says "connection refused" and stops has told the operator
// what happened and not what to do, and the two most common causes here are a
// controlplane on the other port and an expired session.
//
// The bare binary defaults to :8080 while compose publishes :10720, which
// is the mismatch a first run hits.
func unreachable(err error, endpoint string) error {

	hint := ""

	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		var opErr *net.OpError
		if errors.As(err, &opErr) || strings.Contains(err.Error(), "connection refused") {
			hint = fmt.Sprintf("\n  could not reach a controlplane at %s"+
				"\n  set --endpoint or KONFIG_ENDPOINT (compose publishes :10720; the default is :8080)", endpoint)
		}
	}

	return exitError{code: exitUnreachable, err: fmt.Errorf("%w%s", err, hint)}
}

// unauthorized is a session the controlplane would not accept.
func unauthorized(status, body string) error {
	return exitError{
		code: exitUnreachable,
		err:  fmt.Errorf("%s: %s\n  the session is missing or expired: run `konfig login --user <u> --password <p>`", status, body),
	}
}
