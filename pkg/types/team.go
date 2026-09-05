package types

import (
	"time"

	"github.com/google/uuid"
)

// Team is a named group of users within an organisation.
type Team struct {
	Id             uuid.UUID `json:"id"`
	OrganisationId uuid.UUID `json:"-"`
	Name           string    `json:"name"`
	MemberCount    int       `json:"member_count"`
	CreatedAt      time.Time `json:"created_at"`
}

// TeamMember is one user's membership entry in a team.
type TeamMember struct {
	UserId    uuid.UUID `json:"user_id"`
	Email     string    `json:"email"`
	FirstName string    `json:"first_name"`
	LastName  string    `json:"last_name"`
	Role      string    `json:"role"`
	Avatar    string    `json:"avatar"`
}

// AgentTeam is a team an agent is attached to, as returned by the
// agent-teams endpoints.
type AgentTeam struct {
	Id   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}
