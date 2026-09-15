package types

import (
	"time"

	"github.com/google/uuid"
)

// Per-agent identity.
//
// One organisation token was shared by every agent in the org, so it was three
// things at once: proof that a host may join, proof of *which* host it is, and
// the ongoing credential for every heartbeat after that. Anyone holding it could
// enrol a machine, claim any agent id already in the fleet, and receive that
// agent's fully rendered desired state - opened secrets included. Rotating it
// meant redeploying every agent at once.
//
// So it becomes a **bootstrap** credential and nothing else. An agent generates a
// keypair on first boot, enrols once with the org token, and is issued a
// credential of its own. From then on the org token cannot speak for it: a
// second host presenting the same agent id with a different public key is
// refused, and revoking one agent no longer means rotating the fleet.

// Agent enrolment statuses. Accepted means the agent holds a credential and may
// register; pending means it is recorded and awaiting an operator's approval,
// which is only reachable when the deployment turns the acceptance gate on.
const (
	EnrolmentAccepted = "accepted"
	EnrolmentPending  = "pending"
)

// AgentIdentity is one agent's recorded identity: the public key it presented at
// enrolment and the credential it was issued.
//
// The credential is stored as a sha256 hash. It is a bearer token the
// controlplane never needs to read back - only to compare - so storing it
// reversibly would add an exfiltration path worth nothing in return.
type AgentIdentity struct {
	AgentId        string     `json:"agent_id"`
	OrganisationId uuid.UUID  `json:"organisation_id"`
	PublicKey      string     `json:"public_key"`
	Status         string     `json:"status"`
	CreatedAt      time.Time  `json:"created_at"`
	AcceptedAt     *time.Time `json:"accepted_at,omitempty"`
}

// EnrolRequest is an agent asking to join, over NATS request/reply. Token is the
// organisation's enrolment token, used once; PublicKey is the identity the agent
// generated on first boot and will present forever after.
type EnrolRequest struct {
	AgentId   string `json:"agent_id"`
	Name      string `json:"name"`
	Token     string `json:"token"`
	PublicKey string `json:"public_key"`
}

// EnrolReply carries the credential the agent uses from then on, or a non-empty
// Error. Status is "accepted" or "pending": a pending agent has been recorded
// and is waiting for an operator, and holds no credential yet.
//
// Terminal says whether retrying could ever succeed. It exists because the agent
// used to treat every refusal as final and stop asking after one retry, which
// meant the most common failure - a controlplane whose enrolment token is not
// yet bound to an organisation, because nobody has signed in - left the whole
// fleet on the shared organisation token for the life of the process. Almost
// every refusal is transient: a database that is not up, a credential that could
// not be issued, a token that is not bound *yet*. Only a malformed request and
// an agent id already enrolled under a different key can never succeed on a
// retry.
//
// The polarity is deliberate. False means "keep trying", so a reply from a
// controlplane too old to set the field is retried rather than given up on,
// which is the behaviour this field was added to produce.
type EnrolReply struct {
	Credential string `json:"credential,omitempty"`
	Status     string `json:"status,omitempty"`
	Error      string `json:"error,omitempty"`
	Terminal   bool   `json:"terminal,omitempty"`
}
