// Command agent is the konfig agent: the small program on each managed machine
// that connects out to the controlplane over NATS and converges the host to the
// desired state it is sent.
//
// Everything it does lives in internal/agent. This file exists only to be a
// package main, so that the agent's own code can be imported, tested against a
// public surface, and reused by the agentless SSH applier.
package main

import (
	"os"

	"github.com/kontrolplane/konfig/internal/agent"
)

func main() {
	os.Exit(agent.Run(os.Args[1:]))
}
