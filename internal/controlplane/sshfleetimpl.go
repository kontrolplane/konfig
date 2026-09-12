package controlplane

import (
	"context"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The controlplane's side of sshfleet.Fleet.
//
// Only DesiredState is interesting, and it is the reason the interface exists at
// all: an ssh_host is matched by the same selectors and rendered from the same
// profiles as an agent, so the agentless path asks the controlplane what a host
// should look like rather than working it out again. Two renderers would drift,
// and the symptom would be an inventory host quietly converging to something
// nobody declared.

// DesiredState renders what a target should look like. The target an agentless
// converge passes is synthetic - id "ssh:<name>", carrying the host's declared
// facts merged with what it reported - which is exactly what makes the same
// selectors apply to it.
func (cp *Controlplane) DesiredState(ctx context.Context, target *types.Agent) types.DesiredState {
	return cp.render.DesiredState(ctx, target)
}

// Scrub removes any secret revealed to this target from text before it is
// stored. An agentless converge returns the applier's whole output, which can
// quote a rendered file.
func (cp *Controlplane) Scrub(agentId, text string) string {
	return cp.resolver().Scrub(agentId, text)
}
