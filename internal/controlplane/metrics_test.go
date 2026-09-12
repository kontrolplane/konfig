package controlplane

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/types"
)

func TestMetricsHandler(t *testing.T) {

	store := storage.NewFake()
	store.CreateAgent(t.Context(), &types.Agent{Id: "a", Status: types.AgentStatusOnline})
	store.CreateAgent(t.Context(), &types.Agent{Id: "b", Status: types.AgentStatusOnline})
	store.CreateAgent(t.Context(), &types.Agent{Id: "c", Status: types.AgentStatusOffline})

	cp := NewControlplane(store, nil)

	recorder := httptest.NewRecorder()
	cp.metricsHandler(recorder, httptest.NewRequest(http.MethodGet, "/metrics", nil))

	body := recorder.Body.String()
	for _, want := range []string{
		"konfig_up 1",
		`konfig_agents{status="online"} 2`,
		`konfig_agents{status="offline"} 1`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("metrics output missing %q:\n%s", want, body)
		}
	}
}
