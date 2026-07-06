package types

import (
	"time"

	"github.com/google/uuid"
)

// Organisation is the top-level tenant that owns users, teams, and agents.
type Organisation struct {
	Id        uuid.UUID `json:"id"`
	Name      string    `json:"name"`
	CreatedAt time.Time `json:"-"`
	UpdatedAt time.Time `json:"-"`
}
