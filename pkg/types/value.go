package types

import (
	"time"

	"github.com/google/uuid"
)

// Value is org-scoped data targeted at agents by a selector (like a profile).
// The Data of every matching value is merged, highest priority last, and
// exposed to config templates as the `value` variable. This is konfig's
// equivalent of salt value: the values a machine's config is rendered with,
// kept separate from the config itself.
type Value struct {
	Id             uuid.UUID         `json:"id"`
	OrganisationId uuid.UUID         `json:"-"`
	Name           string            `json:"name"`
	Selector       Selector          `json:"selector"`
	Data           map[string]string `json:"data"`
	Priority       int               `json:"priority"`
	CreatedAt      time.Time         `json:"created_at"`
	UpdatedAt      time.Time         `json:"updated_at"`
}
