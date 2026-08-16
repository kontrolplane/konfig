package types

import (
	"time"

	"github.com/google/uuid"
)

// SelectorOperator names how a Requirement compares a fact to its expected
// value. Operators are spelled in full rather than as symbols.
type SelectorOperator string

const (
	OperatorEquals    SelectorOperator = "equals"
	OperatorNotEquals SelectorOperator = "not_equals"
	OperatorMatches   SelectorOperator = "matches" // glob against the fact value
	OperatorIn        SelectorOperator = "in"      // fact value is one of Values
	OperatorExists    SelectorOperator = "exists"  // the fact key is present
)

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
type Profile struct {
	Id             uuid.UUID `json:"id"`
	OrganisationId uuid.UUID `json:"-"`
	Name           string    `json:"name"`
	Selector       Selector  `json:"selector"`
	Document       string    `json:"document"`
	// DocumentPath is where the document came from in the config repo
	// ("profiles/web.hcl"). Kept alongside the body so the console can say where
	// a read-only object is declared, and link to it - the read-only rule is the
	// product's argument rather than a limitation, and it only reads that way if
	// the answer to "where do I change this" is on the page.
	DocumentPath string    `json:"document_path,omitempty"`
	Includes     []Include `json:"includes"`
	Priority     int       `json:"priority"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}
