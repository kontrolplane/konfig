package main

import (
	"fmt"
	"net/http"
	"sort"
)

// metricsHandler serves controlplane metrics in the Prometheus text exposition
// format. It uses no client library: the format is a few lines of text, and a
// dependency for that is not worth it. The endpoint is public (a scraper has no
// session), like /health, and reports fleet-wide counts only, no per-org data.
func (cp *Controlplane) metricsHandler(w http.ResponseWriter, r *http.Request) {

	byStatus := map[string]int{"online": 0, "offline": 0, "unreachable": 0}
	if agents, err := cp.storage.ListAgents(); err == nil {
		for _, agent := range agents {
			byStatus[string(agent.Status)]++
		}
	}

	w.Header().Set("Content-Type", "text/plain; version=0.0.4")

	fmt.Fprintln(w, "# HELP konfig_up 1 when the controlplane is serving.")
	fmt.Fprintln(w, "# TYPE konfig_up gauge")
	fmt.Fprintln(w, "konfig_up 1")

	fmt.Fprintln(w, "# HELP konfig_agents Number of enrolled agents by status.")
	fmt.Fprintln(w, "# TYPE konfig_agents gauge")
	statuses := make([]string, 0, len(byStatus))
	for status := range byStatus {
		statuses = append(statuses, status)
	}
	sort.Strings(statuses)
	for _, status := range statuses {
		fmt.Fprintf(w, "konfig_agents{status=%q} %d\n", status, byStatus[status])
	}
}
