package types

import (
	"strings"
	"time"

	"github.com/google/uuid"
)

// SelectorOperator names how a Requirement compares a fact to its expected
// value, spelled in full rather than as a symbol: equals and not_equals compare
// directly, matches globs against the fact value, in tests membership of
// Values, and exists tests only that the fact key is present.
type SelectorOperator string

const (
	OperatorEquals    SelectorOperator = "equals"
	OperatorNotEquals SelectorOperator = "not_equals"
	OperatorMatches   SelectorOperator = "matches"
	OperatorIn        SelectorOperator = "in"
	OperatorExists    SelectorOperator = "exists"
)

// Operators is the whole vocabulary, in the order a message should list them.
//
// A var rather than a loose set of constants because a parser has to validate
// against it. The matcher answers false for an operator it has never heard of,
// which is the right runtime behaviour - a selector that cannot be evaluated
// must not match - but it means a misspelled operator is indistinguishable from
// a fleet where nothing matches yet. The vocabulary has to be checkable at the
// point the selector is written, and this is what makes it so.
var Operators = []SelectorOperator{
	OperatorEquals,
	OperatorNotEquals,
	OperatorMatches,
	OperatorIn,
	OperatorExists,
}

// Known reports whether o is an operator the matcher can evaluate.
func (o SelectorOperator) Known() bool {
	for _, operator := range Operators {
		if o == operator {
			return true
		}
	}
	return false
}

// OperatorList renders the vocabulary for an error message.
func OperatorList() string {
	names := make([]string, 0, len(Operators))
	for _, operator := range Operators {
		names = append(names, string(operator))
	}
	return strings.Join(names, ", ")
}

// Requirement is one condition a Selector places on an agent's facts.
type Requirement struct {
	Fact     string           `json:"fact"`
	Operator SelectorOperator `json:"operator"`
	Value    string           `json:"value,omitempty"`
	Values   []string         `json:"values,omitempty"`
}

// Selector matches an agent when every Requirement holds (logical AND). An
// empty Requirements list matches every agent.
type Selector struct {
	Requirements []Requirement `json:"requirements"`
}

// Profile is a named, organisation-scoped configuration document applied to
// every agent its Selector matches. Higher Priority wins a resource conflict.
//
// DocumentPath is where the document came from in the config repo
// ("profiles/web.hcl"), kept alongside the body so the console can say where a
// read-only object is declared and link to it: the read-only rule is the
// product's argument rather than a limitation, and it only reads that way if
// the answer to "where do I change this" is on the page.
type Profile struct {
	Id             uuid.UUID `json:"id"`
	OrganisationId uuid.UUID `json:"-"`
	Name           string    `json:"name"`
	Selector       Selector  `json:"selector"`
	Document       string    `json:"document"`
	DocumentPath   string    `json:"document_path,omitempty"`
	Includes       []Include `json:"includes"`
	Priority       int       `json:"priority"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
}
