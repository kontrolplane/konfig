package agent

import (
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestUseraddArgs covers the primary-group handling: an explicit gid wins, and
// when a group with the user's name already exists it becomes -g <name> so
// useradd does not fail recreating it.
//
// the value after -g, or "" for no -g The user name is always the final
// argument.
func TestUseraddArgs(t *testing.T) {
	cases := []struct {
		name            string
		account         types.UserAccount
		sameNameGroup   bool
		wantGroupOption string
	}{
		{
			name:            "explicit gid wins",
			account:         types.UserAccount{Name: "deploy", GID: "2000"},
			sameNameGroup:   true,
			wantGroupOption: "2000",
		},
		{
			name:            "same-name group becomes the primary group",
			account:         types.UserAccount{Name: "traefik", Shell: "/usr/sbin/nologin", Home: "/var/lib/traefik"},
			sameNameGroup:   true,
			wantGroupOption: "traefik",
		},
		{
			name:            "no gid and no group: let useradd default",
			account:         types.UserAccount{Name: "app"},
			sameNameGroup:   false,
			wantGroupOption: "",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			args := useraddArgs(tc.account, tc.sameNameGroup)

			got := groupOption(args)
			if got != tc.wantGroupOption {
				t.Errorf("primary group option = %q, want %q (args: %v)", got, tc.wantGroupOption, args)
			}
			if args[len(args)-1] != tc.account.Name {
				t.Errorf("last arg = %q, want the user name %q", args[len(args)-1], tc.account.Name)
			}
		})
	}
}

// groupOption returns the value following -g, or "" when -g is absent.
func groupOption(args []string) string {
	for i, a := range args {
		if a == "-g" && i+1 < len(args) {
			return args[i+1]
		}
	}
	if strings.Contains(strings.Join(args, " "), "-g") {
		return "<malformed>"
	}
	return ""
}
