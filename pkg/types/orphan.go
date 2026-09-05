package types

import "time"

// OrphanedResource is a resource an agent was last dispatched and that the
// configuration no longer declares.
//
// It is the answer to a question konfig could not previously ask. A declarative
// system's repository says what should exist; deleting a block said nothing,
// and the resource stayed on every host that had it. This names it instead.
//
// OrphanedAt is when the controlplane first noticed, and is zero on the value
// targeting.Orphaned computes - the ledger fills it in, and keeps the first
// answer rather than the newest, so a resource undeclared for a month does not
// read as noticed today.
type OrphanedResource struct {
	Id         string    `json:"id"`
	Kind       string    `json:"kind"`
	OrphanedAt time.Time `json:"orphaned_at,omitzero"`
}
