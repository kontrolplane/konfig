package types

import (
	"time"

	"github.com/google/uuid"
)

// Invitation is a pending invite for an email address to join an organisation.
type Invitation struct {
	Id               uuid.UUID  `json:"id"`
	OrganisationId   uuid.UUID  `json:"-"`
	OrganisationName string     `json:"organisation_name"`
	Email            string     `json:"email"`
	Role             string     `json:"role"`
	TeamId           *uuid.UUID `json:"team_id"`
	TeamName         string     `json:"team_name"`
	Token            string     `json:"token"`
	Status           string     `json:"status"`
	CreatedAt        time.Time  `json:"created_at"`
	ExpiresAt        time.Time  `json:"expires_at"`
}
