package cli

import (
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/kontrolplane/konfig/pkg/secrets"
)

// cmdSeal encrypts a secret to the organisation's public sealing key and prints
// the ENC[...] string, which is safe to commit inside a value block in
// konfig.hcl. The controlplane opens it only while rendering an agent's state.
func cmdSeal(args []string) error {

	fs := flag.NewFlagSet("seal", flag.ExitOnError)
	o := bindCommon(fs)
	value := fs.String("value", "", "the secret to seal (read from stdin if omitted)")
	if err := fs.Parse(args); err != nil {
		return err
	}

	plaintext := *value
	if plaintext == "" {
		data, err := io.ReadAll(os.Stdin)
		if err != nil {
			return err
		}
		plaintext = strings.TrimRight(string(data), "\n")
	}
	if plaintext == "" {
		return usageErrorf("nothing to seal: pass --value or pipe the secret on stdin")
	}

	body, err := o.do("GET", "/organisation/sealing-key", nil)
	if err != nil {
		return err
	}
	var response struct {
		PublicKey string `json:"public_key"`
	}
	if err := json.Unmarshal(body, &response); err != nil {
		return err
	}
	publicKey, err := base64.StdEncoding.DecodeString(response.PublicKey)
	if err != nil {
		return fmt.Errorf("sealing key is not valid base64: %w", err)
	}

	sealed, err := secrets.Seal(publicKey, plaintext)
	if err != nil {
		return err
	}

	fmt.Println(sealed)
	return nil
}
