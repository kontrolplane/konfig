package types

import (
	"time"

	"github.com/google/uuid"
)

// Organisation roles.
const (
	RoleOwner  = "owner"
	RoleAdmin  = "admin"
	RoleMember = "member"
)

// IsOrgManager reports whether a role can manage the org (invite, manage teams,
// and see all agents).
func IsOrgManager(role string) bool {
	return role == RoleOwner || role == RoleAdmin
}

// User is an organisation member: identity, profile, role, and the OAuth
// provider the account came from.
type User struct {
	Id             uuid.UUID `json:"id"`
	OrganisationId uuid.UUID `json:"organisation_id"`
	Email          string    `json:"email"`
	Role           string    `json:"role"`
	FirstName      string    `json:"first_name"`
	LastName       string    `json:"last_name"`
	Avatar         string    `json:"avatar"`
	AvatarColor    string    `json:"avatar_color"`
	Provider       string    `json:"provider"`
	ProviderUserId string    `json:"provider_user_id"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
}
