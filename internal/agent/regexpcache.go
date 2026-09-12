package agent

import (
	"regexp"
	"sync"
)

// Compiled operator regexps, kept across converges.
//
// A line_in_file resource carries its pattern as a string an operator wrote, so
// it cannot be a package-level MustCompile the way sysctl's parser is. That left
// it compiling on every apply: once per matching resource, per converge, per
// drift interval, forever - and always the same handful of patterns, because the
// patterns come from configuration that changes rarely.
//
// Bounded by how many distinct patterns the host's own configuration declares,
// which is what makes an unbounded map safe here: nothing an agent receives can
// grow it except the config it is being asked to apply.
var (
	compiledMutex sync.RWMutex
	compiled      = map[string]*regexp.Regexp{}
)

// compilePattern returns the compiled form of an operator-supplied pattern.
//
// A pattern that does not compile is not cached: the error is what the caller
// reports, and caching a failure would only keep the bad pattern alive after the
// operator fixed it.
func compilePattern(pattern string) (*regexp.Regexp, error) {

	compiledMutex.RLock()
	cached, ok := compiled[pattern]
	compiledMutex.RUnlock()
	if ok {
		return cached, nil
	}

	expression, err := regexp.Compile(pattern)
	if err != nil {
		return nil, err
	}

	compiledMutex.Lock()
	compiled[pattern] = expression
	compiledMutex.Unlock()

	return expression, nil
}
