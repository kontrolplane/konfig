#!/bin/sh
# konfig agent installer. Downloads the latest agent binary for this host and,
# when enrolment details are supplied, installs and starts it as a service.
#
#   curl -fsSL https://raw.githubusercontent.com/kontrolplane/konfig/main/install.sh | \
#     KONFIG_NATS_URL=nats://<token>@<host>:4222 \
#     KONFIG_AGENT_TOKEN=<org-agent-token> sh
set -eu

REPO="kontrolplane/konfig"
BIN_DIR="${KONFIG_BIN_DIR:-/usr/local/bin}"

os=$(uname -s | tr '[:upper:]' '[:lower:]')
arch=$(uname -m)
case "$arch" in
  x86_64 | amd64) arch=amd64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "unsupported arch: $arch" >&2; exit 1 ;;
esac
case "$os" in
  linux | darwin) ;;
  *) echo "unsupported os: $os" >&2; exit 1 ;;
esac

# sudo only when not already root.
sudo=""
[ "$(id -u)" -ne 0 ] && sudo="sudo"

asset="konfig-agent-${os}-${arch}"

# A specific release, or the newest. Pinning matters for the same reason it
# matters anywhere else konfig touches: a fleet that cannot say which version it
# installed cannot roll one back.
if [ -n "${KONFIG_VERSION:-}" ]; then
  base="https://github.com/$REPO/releases/download/${KONFIG_VERSION}"
else
  base="https://github.com/$REPO/releases/latest/download"
fi

echo "downloading $asset ..."
tmp=$(mktemp)
sums=$(mktemp)
trap 'rm -f "$tmp" "$sums"' EXIT
curl -fsSL "$base/$asset" -o "$tmp"

# Verify before installing. konfig refuses to extract an `archive` resource
# without a sha256 and says why: something fetched over the network and run on
# the strength of its URL alone is not verified. This binary runs as root on
# every host it is installed on, so it is held to the standard konfig holds a
# fleet's archives to.
if curl -fsSL "$base/SHA256SUMS" -o "$sums" 2>/dev/null && [ -s "$sums" ]; then
  expected=$(grep " $asset\$" "$sums" | awk '{print $1}')
  if [ -z "$expected" ]; then
    echo "SHA256SUMS does not list $asset; refusing to install" >&2
    exit 1
  fi

  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$tmp" | awk '{print $1}')
  elif command -v shasum >/dev/null 2>&1; then
    actual=$(shasum -a 256 "$tmp" | awk '{print $1}')
  else
    echo "no sha256sum or shasum available to verify the download; refusing to install" >&2
    exit 1
  fi

  if [ "$expected" != "$actual" ]; then
    echo "checksum mismatch for $asset" >&2
    echo "  expected $expected" >&2
    echo "  actual   $actual" >&2
    exit 1
  fi
  echo "verified $asset against SHA256SUMS"
else
  # Releases before checksums existed have no SHA256SUMS to check against.
  # Refusing outright would make the installer useless for them, so it says so
  # loudly rather than implying a verification it did not do.
  echo "warning: no SHA256SUMS published for this release; the download is unverified" >&2
fi

$sudo install -m 0755 "$tmp" "$BIN_DIR/konfig-agent"
echo "installed $BIN_DIR/konfig-agent"

# Without enrolment details we can't start the agent; print how to run it.
if [ -z "${KONFIG_AGENT_TOKEN:-}" ] || [ -z "${KONFIG_NATS_URL:-}" ]; then
  echo "set KONFIG_NATS_URL and KONFIG_AGENT_TOKEN to auto-start the agent"
  exit 0
fi

# note: systemd only. Other init systems fall back to a manual run line.
if ! command -v systemctl >/dev/null 2>&1; then
  echo "systemd not found; run the agent manually:"
  echo "  NATS_URL='$KONFIG_NATS_URL' AGENT_TOKEN='***' konfig-agent"
  exit 0
fi

$sudo mkdir -p /etc/konfig
{
  echo "NATS_URL=$KONFIG_NATS_URL"
  echo "AGENT_TOKEN=$KONFIG_AGENT_TOKEN"
  [ -n "${KONFIG_AGENT_ID:-}" ] && echo "AGENT_ID=$KONFIG_AGENT_ID"
  [ -n "${KONFIG_AGENT_NAME:-}" ] && echo "AGENT_NAME=$KONFIG_AGENT_NAME"
  [ -n "${KONFIG_AGENT_FACTS:-}" ] && echo "AGENT_FACTS=$KONFIG_AGENT_FACTS"
} | $sudo tee /etc/konfig/agent.env >/dev/null

# This file holds the organisation's enrolment token, and `tee` created it at the
# caller's umask - so on a default system every local user on every host
# installed this way could read the credential that joins the fleet. The agent
# writes its own keypair and credential at 0600 (see internal/agent/identity.go);
# the installer had been less careful than the thing it installs.
$sudo chmod 0600 /etc/konfig/agent.env

$sudo tee /etc/systemd/system/konfig-agent.service >/dev/null <<EOF
[Unit]
Description=konfig agent
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=/etc/konfig/agent.env
ExecStart=$BIN_DIR/konfig-agent
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

$sudo systemctl daemon-reload
$sudo systemctl enable --now konfig-agent
echo "konfig-agent service started; check: systemctl status konfig-agent"
