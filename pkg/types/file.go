package types

import (
	"time"

	"github.com/google/uuid"
)

// Artifact is a stored file in the org's file store, content-addressed by its
// sha256 Hash. A `file` resource references it with `source = "konfig://<name>"`;
// the controlplane inlines the content into the desired state at dispatch time.
type Artifact struct {
	Id             uuid.UUID `json:"id"`
	OrganisationId uuid.UUID `json:"-"`
	Name           string    `json:"name"`
	Hash           string    `json:"hash"`
	Size           int64     `json:"size"`
	Content        []byte    `json:"-"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
}
