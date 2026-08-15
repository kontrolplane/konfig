package targeting

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The console re-implements this matcher in TypeScript (client/src/lib/selector.ts)
// so it can predict which agents a profile reaches, a schedule fires on, or an
// orchestration step targets. Two implementations of one rule drift, and this one
// drifts silently: the console shows a fleet that is not the fleet that converges.
//
// So both read the same fixture. These cases run here and in selector.test.ts, and
// a case added to the file has to satisfy both or one of them goes red.
func TestSelectorParity(t *testing.T) {

	path := filepath.Join("..", "..", "client", "src", "lib", "selector-parity.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading the shared fixture: %v (it is the client's, on purpose: the console is the side that drifts)", err)
	}

	var fixture struct {
		Cases []struct {
			Name     string              `json:"name"`
			Selector []types.Requirement `json:"selector"`
			Facts    map[string]string   `json:"facts"`
			Matches  bool                `json:"matches"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatalf("decoding the shared fixture: %v", err)
	}
	if len(fixture.Cases) == 0 {
		t.Fatal("the shared fixture is empty")
	}

	for _, testCase := range fixture.Cases {
		t.Run(testCase.Name, func(t *testing.T) {
			got := Matches(testCase.Facts, types.Selector{Requirements: testCase.Selector})
			if got != testCase.Matches {
				t.Errorf("Matches(%v, %v) = %v, want %v: the console and the controlplane disagree about this selector",
					testCase.Facts, testCase.Selector, got, testCase.Matches)
			}
		})
	}
}
