package sshexec

import (
	"encoding/json"
	"os"
	"strconv"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestSSHConvergeRoundTrip exercises the agentless mechanism against a real
// sshd: push the applier binary, push a desired state, run the applier, and
// confirm it converged (wrote the file) on the host. It is gated on the same
// KONFIG_TEST_SSH_* env the deployment uses, so CI without an sshd skips it.
//
// Run it against a throwaway sshd container with:
//
//	KONFIG_TEST_SSH_ADDR=127.0.0.1:2222 \
//	KONFIG_TEST_SSH_USER=root \
//	KONFIG_SSH_KEY=/path/id_ed25519 \
//	KONFIG_SSH_KNOWN_HOSTS=/path/known_hosts \
//	KONFIG_TEST_APPLIER=/path/konfig-agent-linux \
//	go test ./pkg/sshexec -run TestSSHConvergeRoundTrip -v
func TestSSHConvergeRoundTrip(t *testing.T) {

	addr := os.Getenv("KONFIG_TEST_SSH_ADDR")
	applierPath := os.Getenv("KONFIG_TEST_APPLIER")
	if addr == "" || applierPath == "" {
		t.Skip("set KONFIG_TEST_SSH_ADDR and KONFIG_TEST_APPLIER (plus KONFIG_SSH_KEY/KONFIG_SSH_KNOWN_HOSTS) to run")
	}

	host, portStr, ok := strings.Cut(addr, ":")
	if !ok {
		t.Fatalf("KONFIG_TEST_SSH_ADDR must be host:port, got %q", addr)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil {
		t.Fatal(err)
	}
	user := os.Getenv("KONFIG_TEST_SSH_USER")
	if user == "" {
		user = "root"
	}

	config := Config{
		PrivateKeyPath: os.Getenv("KONFIG_SSH_KEY"),
		KnownHostsPath: os.Getenv("KONFIG_SSH_KNOWN_HOSTS"),
	}
	target := types.SSHHost{Name: "test", Address: host, User: user, Port: port}

	client, err := Dial(config, target)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer client.Close()

	applier, err := os.ReadFile(applierPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.Run("mkdir -p /opt/konfig"); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := client.PushFile("/opt/konfig/konfig-agent", applier, "0755"); err != nil {
		t.Fatalf("push applier: %v", err)
	}

	marker := "/tmp/konfig-ssh-converge"
	client.Run("rm -f " + marker)
	state := types.DesiredState{Files: []types.File{{Name: "marker", Path: marker, Content: "converged\n"}}}
	payload, _ := json.Marshal(map[string]interface{}{"state": state, "test": false})
	if err := client.PushFile("/opt/konfig/state.json", payload, "0600"); err != nil {
		t.Fatalf("push state: %v", err)
	}

	report, err := client.Run("/opt/konfig/konfig-agent apply /opt/konfig/state.json")
	if err != nil {
		t.Fatalf("apply failed: %v\n%s", err, report)
	}

	out, err := client.Run("cat " + marker)
	if err != nil || strings.TrimSpace(out) != "converged" {
		t.Fatalf("state did not converge on the host: out=%q err=%v\nreport:\n%s", out, err, report)
	}
}
