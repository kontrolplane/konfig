package orgsecrets

import (
	"encoding/base64"
	"encoding/hex"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
)

// Scrubbing a secret out of what a host sends back.
//
// The scrubber replaced the tracked plaintext, literally, and nothing else - so
// a secret survived intact the moment anything touched its spelling on the way
// back. Three of those are not exotic, they are the ordinary path:
//
//   - **the report field is JSON**. A converge report is encoded and then
//     scrubbed as *text*, so a secret holding a quote or a backslash arrived
//     escaped, did not match its own plaintext, and was written to the database
//     in full. Nothing unusual had to happen; the secret only had to contain a
//     character JSON escapes.
//   - **`| base64`**. A command that encodes a value, a rendered Kubernetes
//     Secret, a Basic auth header. The roadmap named this one specifically.
//   - **a line break**. A tool that wraps output at a column puts a newline
//     through the middle of a token, and the literal never matches again.
//
// So a revealed plaintext is expanded once, at reveal time, into every cheap
// spelling of itself, and the scrub replaces all of them. Perfect is not on
// offer and is not claimed: a secret a host compresses, encrypts, or prints one
// character per line with a prefix will get through. What is closed is the set
// of transformations that happen by accident, which is the set that actually
// leaks secrets.

// redactionMarker is what a matched secret is replaced with.
const redactionMarker = "[redacted]"

// minimumDerivedLength is how short a plaintext may be before its *derived*
// spellings stop being worth matching. The hex of "a" is "61" and its base64 is
// "YQ==": at that length a derived form matches coincidence far more often than
// it matches the secret, and a report that is mostly `[redacted]` is a report
// nobody reads, which is its own way of hiding a leak. The plaintext itself is
// always replaced whatever its length, because that is what the scrubber has
// always done and narrowing it would be a regression.
const minimumDerivedLength = 4

// minimumSplitLength is the stricter floor for the whitespace-tolerant pattern,
// which is the loosest matcher here: it accepts a break between any two
// characters, so on a short value it would redact ordinary prose.
const minimumSplitLength = 8

// maximumSplitLength bounds the pattern's size. A plaintext longer than this is
// left to the literal forms - a secret that long is a key or a certificate, and
// those carry their own newlines, which excludes them from this form anyway.
const maximumSplitLength = 128

// redactor holds every spelling of one agent's revealed secrets.
type redactor struct {
	// literals are exact strings to replace, longest first so a longer spelling
	// is taken before a shorter one that happens to sit inside it.
	literals []string
	// patterns are the whitespace-tolerant forms, applied after the literals.
	patterns []*regexp.Regexp
}

// newRedactor expands revealed plaintexts into what a report might carry them in.
func newRedactor(plaintexts []string) *redactor {

	seen := map[string]bool{}
	literals := []string{}

	add := func(variant string) {
		if variant == "" || seen[variant] {
			return
		}
		seen[variant] = true
		literals = append(literals, variant)
	}

	patterns := []*regexp.Regexp{}

	for _, plaintext := range plaintexts {
		if plaintext == "" {
			continue
		}
		add(plaintext)
		for _, variant := range derivedSpellings(plaintext) {
			add(variant)
		}
		if pattern := splitPattern(plaintext); pattern != nil {
			patterns = append(patterns, pattern)
		}
	}

	// Longest first. Two secrets where one is a suffix of the other, or a
	// derived form that contains a shorter one, would otherwise leave the tail of
	// the longer one in the text beside a marker.
	sort.SliceStable(literals, func(i, j int) bool { return len(literals[i]) > len(literals[j]) })

	return &redactor{literals: literals, patterns: patterns}
}

// scrub replaces every known spelling of a secret in text.
func (r *redactor) scrub(text string) string {

	if r == nil {
		return text
	}

	for _, literal := range r.literals {
		text = strings.ReplaceAll(text, literal, redactionMarker)
	}
	for _, pattern := range r.patterns {
		text = pattern.ReplaceAllString(text, redactionMarker)
	}
	return text
}

// derivedSpellings returns the encodings and escapings of a plaintext that a
// report can plausibly carry instead of the plaintext itself.
func derivedSpellings(plaintext string) []string {

	if len(plaintext) < minimumDerivedLength {
		return nil
	}

	variants := []string{}
	raw := []byte(plaintext)

	// Both alphabets, padded and unpadded: `base64` the tool pads, JSON encoders
	// and JWT-adjacent code do not, and the URL alphabet is what anything that
	// puts a token in a query string uses.
	for _, encoding := range []*base64.Encoding{
		base64.StdEncoding, base64.RawStdEncoding,
		base64.URLEncoding, base64.RawURLEncoding,
	} {
		variants = append(variants, encoding.EncodeToString(raw))
	}

	// The same value *inside* a larger base64 blob - a rendered Kubernetes Secret,
	// an encoded config file - which is not the standalone encoding above unless
	// the secret happens to begin on a three-byte boundary. See embeddedBase64.
	variants = append(variants, embeddedBase64(raw)...)

	variants = append(variants, hex.EncodeToString(raw), strings.ToUpper(hex.EncodeToString(raw)))

	// The escaped body of a quoted string, which is what a secret looks like once
	// it is inside the JSON report or a `%q` in an error. Only the body: the
	// surrounding quotes belong to the text around it, not to the secret.
	if quoted := strconv.Quote(plaintext); quoted != `"`+plaintext+`"` {
		variants = append(variants, strings.TrimSuffix(strings.TrimPrefix(quoted, `"`), `"`))
	}

	variants = append(variants, url.QueryEscape(plaintext), url.PathEscape(plaintext))

	// Anything that came back as the plaintext itself is already covered, and
	// anything too short to be distinctive is dropped for the reason above.
	kept := make([]string, 0, len(variants))
	for _, variant := range variants {
		if variant != plaintext && len(variant) >= minimumDerivedLength {
			kept = append(kept, variant)
		}
	}
	return kept
}

// embeddedBase64 returns the runs of base64 that a value produces when it is
// encoded as part of something larger.
//
// base64 works in three-byte groups, so a secret sitting at byte offset 7 of a
// file encodes to characters that share their bits with the bytes either side of
// it: its standalone encoding appears nowhere in the result. Encoding it at each
// of the three possible alignments and keeping only the characters that depend on
// the secret alone - dropping the leading characters that carry filler bits and
// the trailing group that would carry whatever follows - gives a run that does
// appear verbatim.
//
// Up to two bytes at each end of the secret are therefore not covered by this
// form. That is a deliberate floor rather than an oversight: the alternative is
// the whole value in the clear, and the leading and trailing characters cannot be
// predicted without knowing what surrounds it.
func embeddedBase64(raw []byte) []string {

	runs := []string{}

	for _, encoding := range []*base64.Encoding{base64.RawStdEncoding, base64.RawURLEncoding} {
		for shift := 0; shift < 3; shift++ {

			padded := append(make([]byte, shift), raw...)
			encoded := encoding.EncodeToString(padded)

			// Characters wholly determined by the filler bytes, and the trailing
			// partial group whose bits the following bytes would land in.
			front := (shift*8 + 5) / 6
			complete := ((shift + len(raw)) / 3) * 4

			if complete <= front || complete-front < minimumSplitLength || complete > len(encoded) {
				continue
			}
			runs = append(runs, encoded[front:complete])
		}
	}

	return runs
}

// splitPattern matches a plaintext with arbitrary whitespace between its
// characters, which is what a line-wrapping tool leaves behind.
//
// It returns nil for a value that is too short to tell from prose, too long to
// be worth a pattern that size, or that carries whitespace of its own - the last
// because a multi-line secret has no single unbroken spelling to re-break, and
// the literal already covers it.
func splitPattern(plaintext string) *regexp.Regexp {

	if len(plaintext) < minimumSplitLength || len(plaintext) > maximumSplitLength {
		return nil
	}
	if strings.IndexFunc(plaintext, unicode.IsSpace) >= 0 {
		return nil
	}

	var builder strings.Builder
	for index, character := range plaintext {
		if index > 0 {
			builder.WriteString(`\s*`)
		}
		builder.WriteString(regexp.QuoteMeta(string(character)))
	}

	// A pattern that will not compile must not take the scrubber down with it:
	// the literal forms still apply, and a scrubber that panics on an unusual
	// secret is worse than one that covers a little less of it.
	pattern, err := regexp.Compile(builder.String())
	if err != nil {
		return nil
	}
	return pattern
}
