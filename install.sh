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
url="https://github.com/$REPO/releases/latest/download/$asset"

echo "downloading $asset ..."
tmp=$(mktemp)
curl -fsSL "$url" -o "$tmp"
$sudo install -m 0755 "$tmp" "$BIN_DIR/konfig-agent"
rm -f "$tmp"
echo "installed $BIN_DIR/konfig-agent"

# Without enrolment details we can't start the agent; print how to run it.
if [ -z "${KONFIG_AGENT_TOKEN:-}" ] || [ -z "${KONFIG_NATS_URL:-}" ]; then
  echo "set KONFIG_NATS_URL and KONFIG_AGENT_TOKEN to auto-start the agent"
  exit 0
fi

# ponytail: systemd only. Other init systems fall back to a manual run line.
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
