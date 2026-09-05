package types

import (
	"time"

	"github.com/google/uuid"
)

// SSHHost is a machine an organisation manages over SSH rather than with an
// agent. It carries facts so the same selectors, profiles, and values that
// target agents target it too: one config tree, two transports. The SSH
// executor that converges it is a later slice; this is the inventory it reads.
type SSHHost struct {
	Id             uuid.UUID         `json:"id"`
	OrganisationId uuid.UUID         `json:"-"`
	Name           string            `json:"name"`
	Address        string            `json:"address"`
	User           string            `json:"user"`
	Port           int               `json:"port"`
	Facts          map[string]string `json:"facts"`
	CreatedAt      time.Time         `json:"created_at"`
	UpdatedAt      time.Time         `json:"updated_at"`
}
