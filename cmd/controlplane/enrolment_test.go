package main

import (
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/types"
)

// A fleet that re-homes into a new organisation must announce itself there, or
// that organisation's event stream stays blank while its agents converge. It
// must not re-announce on every beat, which would flood the stream.
func TestJoinedOrganisation(t *testing.T) {

	one, two := uuid.New(), uuid.New()

	cases := []struct {
		name      string
		existing  *types.Agent
		lookupErr error
		current   uuid.UUID
		want      bool
	}{
		{
			name:     "token rebound to another organisation",
			existing: &types.Agent{OrganisationId: one},
			current:  two,
			want:     true,
		},
		{
			name:     "unassigned agent adopted by an organisation",
			existing: &types.Agent{OrganisationId: uuid.Nil},
			current:  one,
			want:     true,
		},
		{
			name:     "steady state: same organisation every beat",
			existing: &types.Agent{OrganisationId: one},
			current:  one,
			want:     false,
		},
		{
			name:      "first sighting: registration already announced it",
			lookupErr: errors.New("not found"),
			current:   one,
			want:      false,
		},
		{
			name:     "still unassigned: no organisation to announce in",
			existing: &types.Agent{OrganisationId: uuid.Nil},
			current:  uuid.Nil,
			want:     false,
		},
		{
			name:     "left an organisation for none",
			existing: &types.Agent{OrganisationId: one},
			current:  uuid.Nil,
			want:     false,
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			got := joinedOrganisation(testCase.existing, testCase.lookupErr, testCase.current)
			if got != testCase.want {
				t.Errorf("joinedOrganisation = %v, want %v", got, testCase.want)
			}
		})
	}
}
