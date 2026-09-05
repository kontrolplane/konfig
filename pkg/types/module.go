package types

import (
	"time"

	"github.com/google/uuid"
)

// ModuleParameter declares a value a module expects when included. The
// default is used when an include does not supply the parameter.
//
// Default is a pointer so "no default, an include must supply this" stays
// distinguishable from "defaults to the empty string", which is a real thing to
// declare (an optional flag that renders to nothing). Collapsed into a bare
// string the two are the same value, and every reader downstream, the console's
// include lint and konfig validate among them, has to call a deliberate
// `default = ""` a missing argument.
type ModuleParameter struct {
	Name    string  `json:"name"`
	Default *string `json:"default,omitempty"`
}

// Value resolves the parameter's default: the declared one, or empty when the
// parameter declares none. Rendering treats both the same; only the authoring
// tools care about the difference.
func (p ModuleParameter) Value() string {
	if p.Default == nil {
		return ""
	}
	return *p.Default
}

// Required reports whether an include has to supply this parameter, which is
// exactly the case where no default was declared.
func (p ModuleParameter) Required() bool { return p.Default == nil }

// Module is a reusable, parameterised configuration document. Profiles include
// modules (with argument values) to compose shared config. Its document is
// rendered with the agent's normal template context plus a `params` map of the
// resolved arguments. DocumentPath is where the document came from in the
// config repo ("modules/nginx.hcl"); see types.Profile.DocumentPath.
type Module struct {
	Id             uuid.UUID         `json:"id"`
	OrganisationId uuid.UUID         `json:"-"`
	Name           string            `json:"name"`
	Document       string            `json:"document"`
	DocumentPath   string            `json:"document_path,omitempty"`
	Parameters     []ModuleParameter `json:"parameters"`
	CreatedAt      time.Time         `json:"created_at"`
	UpdatedAt      time.Time         `json:"updated_at"`
}

// Include references a module by name and supplies its argument values.
type Include struct {
	Module string            `json:"module"`
	Args   map[string]string `json:"args"`
}
