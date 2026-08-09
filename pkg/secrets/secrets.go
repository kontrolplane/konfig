// Package secrets implements konfig's sealed-in-git secrets. A value is sealed
// to an organisation's public key with a NaCl anonymous box, producing an
// ENC[...] string safe to commit; only the controlplane, holding the org's
// private key (itself encrypted at rest with the master key), can open it, and
// only at render time. The primitives here have no konfig dependencies so they
// are straightforward to test.
package secrets

import (
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"strings"

	"golang.org/x/crypto/nacl/box"
	"golang.org/x/crypto/nacl/secretbox"
)

const (
	prefix = "ENC["
	suffix = "]"
)

// IsSealed reports whether a value is a sealed secret (an ENC[...] literal).
func IsSealed(value string) bool {
	return strings.HasPrefix(value, prefix) && strings.HasSuffix(value, suffix)
}

// GenerateKeypair returns a new curve25519 keypair for an organisation.
func GenerateKeypair() (publicKey, privateKey []byte, err error) {
	pub, priv, err := box.GenerateKey(rand.Reader)
	if err != nil {
		return nil, nil, err
	}
	return pub[:], priv[:], nil
}

// Seal encrypts plaintext to the recipient public key (anonymous sender) and
// wraps it as an ENC[...] string. Anyone with the public key can seal; only the
// holder of the private key can open.
func Seal(publicKey []byte, plaintext string) (string, error) {
	pub, err := toKey(publicKey)
	if err != nil {
		return "", err
	}
	sealed, err := box.SealAnonymous(nil, []byte(plaintext), pub, rand.Reader)
	if err != nil {
		return "", err
	}
	return prefix + base64.StdEncoding.EncodeToString(sealed) + suffix, nil
}

// Open decrypts an ENC[...] value with the organisation keypair.
func Open(publicKey, privateKey []byte, sealed string) (string, error) {
	if !IsSealed(sealed) {
		return "", fmt.Errorf("not a sealed value")
	}
	raw, err := base64.StdEncoding.DecodeString(sealed[len(prefix) : len(sealed)-len(suffix)])
	if err != nil {
		return "", fmt.Errorf("sealed value is not valid base64: %w", err)
	}
	pub, err := toKey(publicKey)
	if err != nil {
		return "", err
	}
	priv, err := toKey(privateKey)
	if err != nil {
		return "", err
	}
	opened, ok := box.OpenAnonymous(nil, raw, pub, priv)
	if !ok {
		return "", fmt.Errorf("decryption failed (wrong key or corrupt ciphertext)")
	}
	return string(opened), nil
}

// EncryptPrivateKey wraps an org private key with the controlplane master key
// for storage at rest (secretbox, random nonce prepended).
func EncryptPrivateKey(masterKey, privateKey []byte) ([]byte, error) {
	key, err := toKey(masterKey)
	if err != nil {
		return nil, err
	}
	var nonce [24]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return nil, err
	}
	return secretbox.Seal(nonce[:], privateKey, &nonce, key), nil
}

// DecryptPrivateKey unwraps a stored org private key with the master key.
func DecryptPrivateKey(masterKey, ciphertext []byte) ([]byte, error) {
	key, err := toKey(masterKey)
	if err != nil {
		return nil, err
	}
	if len(ciphertext) < 24 {
		return nil, fmt.Errorf("stored private key is too short")
	}
	var nonce [24]byte
	copy(nonce[:], ciphertext[:24])
	opened, ok := secretbox.Open(nil, ciphertext[24:], &nonce, key)
	if !ok {
		return nil, fmt.Errorf("unwrapping private key failed (wrong master key?)")
	}
	return opened, nil
}

// ParseMasterKey decodes a base64 KONFIG_MASTER_KEY into a 32-byte key. An empty
// string returns a nil key, which disables secrets.
func ParseMasterKey(encoded string) ([]byte, error) {
	if encoded == "" {
		return nil, nil
	}
	key, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, fmt.Errorf("KONFIG_MASTER_KEY must be base64: %w", err)
	}
	if len(key) != 32 {
		return nil, fmt.Errorf("KONFIG_MASTER_KEY must decode to 32 bytes, got %d", len(key))
	}
	return key, nil
}

func toKey(b []byte) (*[32]byte, error) {
	if len(b) != 32 {
		return nil, fmt.Errorf("key must be 32 bytes, got %d", len(b))
	}
	var key [32]byte
	copy(key[:], b)
	return &key, nil
}
