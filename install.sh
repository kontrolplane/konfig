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

# Everything this needs, checked before any work is done.
#
# Without this the failure lands after the download has already succeeded, as a
# raw "sudo: command not found" from a line that is about installing - which
# tells a user nothing about what to do. A minimal container running as a
# non-root user is the ordinary case here, not an exotic one.
for tool in curl install; do
  command -v "$tool" >/dev/null 2>&1 || {
    echo "$tool is required but is not installed" >&2
    exit 1
  }
done

# sudo only when not already root.
sudo=""
if [ "$(id -u)" -ne 0 ]; then
  if command -v sudo >/dev/null 2>&1; then
    sudo="sudo"
  else
    echo "not running as root, and sudo is not installed" >&2
    echo "  re-run as root, or set KONFIG_BIN_DIR to a directory you can write" >&2
    exit 1
  fi
fi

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
# -f suppresses the HTTP error body and -s suppresses curl's own message, so
# without this the user sees "downloading ..." and then nothing at all: no error,
# no explanation, just an exit. That is the single most likely first run for
# anyone who mistypes KONFIG_VERSION, since the tag is interpolated verbatim.
if ! curl -fsSL --retry 3 --retry-connrefused "$base/$asset" -o "$tmp"; then
  echo "could not download $base/$asset" >&2
  echo "  releases: https://github.com/$REPO/releases" >&2
  if [ -n "${KONFIG_VERSION:-}" ]; then
    echo "  KONFIG_VERSION must be the tag exactly as published, such as v1.2.0 (got '$KONFIG_VERSION')" >&2
  fi
  exit 1
fi

# Verify before installing. konfig refuses to extract an `archive` resource
# without a sha256 and says why: something fetched over the network and run on
# the strength of its URL alone is not verified. This binary runs as root on
# every host it is installed on, so it is held to the standard konfig holds a
# fleet's archives to.
# The status code is the thing, not merely whether the fetch worked.
#
# Collapsing 404, DNS failure, a 500, a proxy interception and a dropped
# connection into one boolean meant any of them fell through to "no SHA256SUMS
# published" and installed anyway - so anyone able to influence the binary
# response could also fail the checksum request and the installer would quietly
# downgrade itself to no verification. The escape hatch for releases that predate
# checksums is real, but it has to be opt-in and it must not cover a network
# failure.
status=$(curl -sSL -o "$sums" -w '%{http_code}' "$base/SHA256SUMS" 2>/dev/null) || status=000

if [ "$status" = 200 ] && [ -s "$sums" ]; then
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
elif [ "$status" = 404 ] && [ "${KONFIG_ALLOW_UNVERIFIED:-}" = 1 ]; then
  # Releases before checksums existed have no SHA256SUMS to check against.
  # Refusing outright would make the installer useless for them, so it can be
  # asked to proceed - and says so loudly rather than implying a verification it
  # did not do.
  echo "warning: no SHA256SUMS published for this release; the download is unverified" >&2
else
  echo "could not verify $asset: fetching SHA256SUMS returned HTTP $status" >&2
  echo "  refusing to install an unverified binary that will run as root" >&2
  echo "  set KONFIG_ALLOW_UNVERIFIED=1 only if this release predates checksums" >&2
  exit 1
fi

# Atomically, into a directory that exists.
#
# `install` truncates its destination, and writing a binary that is currently
# executing returns ETXTBSY on Linux - so upgrading a host where the agent is
# running failed with "Text file busy" from a line about installing. Renaming
# over it works on a running binary, which is what makes this re-runnable.
$sudo install -d -m 0755 "$BIN_DIR"
$sudo install -m 0755 "$tmp" "$BIN_DIR/.konfig-agent.new"
$sudo mv -f "$BIN_DIR/.konfig-agent.new" "$BIN_DIR/konfig-agent"

# Claimed is not verified. `konfig-agent version` needs no configuration and
# exits 0, so this is free - and it is what catches a wrong-arch binary on a host
# whose uname lied, a truncated unverified download, and a KONFIG_BIN_DIR mounted
# noexec.
if ! installed=$("$BIN_DIR/konfig-agent" version 2>&1); then
  echo "installed $BIN_DIR/konfig-agent, but it does not run on this host:" >&2
  echo "  $installed" >&2
  exit 1
fi
echo "installed $BIN_DIR/konfig-agent ($(echo "$installed" | head -1))"

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "note: $BIN_DIR is not on your PATH; invoke it as $BIN_DIR/konfig-agent" >&2 ;;
esac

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
