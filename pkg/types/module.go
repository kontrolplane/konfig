package types

import (
	"time"

	"github.com/google/uuid"
)

// ModuleParameter declares a value a module expects when included. The
// default is used when an include does not supply the parameter.
type ModuleParameter struct {
	Name    string `json:"name"`
	Default string `json:"default,omitempty"`
}

// Module is a reusable, parameterised configuration document. Profiles include
// modules (with argument values) to compose shared config, konfig's equivalent
// of a salt module. Its document is rendered with the agent's normal template
// context plus a `params` map of the resolved arguments.
type Module struct {
	Id             uuid.UUID          `json:"id"`
	OrganisationId uuid.UUID          `json:"-"`
	Name           string             `json:"name"`
	Format         string             `json:"format"`
	Document       string             `json:"document"`
	Parameters     []ModuleParameter `json:"parameters"`
	CreatedAt      time.Time          `json:"created_at"`
	UpdatedAt      time.Time          `json:"updated_at"`
}

// Include references a module by name and supplies its argument values.
type Include struct {
	Module string            `json:"module"`
	Args   map[string]string `json:"args"`
}
