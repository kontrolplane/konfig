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

# 0700, matching what the package ships and what the agent's own MkdirAll asks
# for - and MkdirAll cannot tighten a directory that already exists, so whoever
# creates it decides.
$sudo install -d -m 0700 /etc/konfig

# An existing file is left alone.
#
# This used to overwrite unconditionally, so re-running the installer - which is
# how an upgrade is done - discarded any KONFIG_PATCH_FACTS_ENABLED, AGENT_FACTS
# or proxy setting the operator had added by hand. The package marks this exact
# file `config|noreplace` for the same reason.
if [ -e /etc/konfig/agent.env ] && [ "${KONFIG_FORCE:-}" != 1 ]; then
  echo "/etc/konfig/agent.env already exists; leaving it as it is"
  echo "  set KONFIG_FORCE=1 to overwrite it with the values passed to this script"
else
  # Created at 0600 *before* anything is written into it.
  #
  # The mode used to be applied on the line after the write, and `tee` creates at
  # the caller's umask - so on a default system there was a window in which every
  # local user could read the credential that joins the fleet. The agent writes
  # its own keypair and credential at 0600; the installer had been less careful
  # than the thing it installs.
  $sudo install -m 0600 /dev/null /etc/konfig/agent.env
  {
    echo "NATS_URL=$KONFIG_NATS_URL"
    echo "AGENT_TOKEN=$KONFIG_AGENT_TOKEN"
    [ -n "${KONFIG_AGENT_ID:-}" ] && echo "AGENT_ID=$KONFIG_AGENT_ID"
    [ -n "${KONFIG_AGENT_NAME:-}" ] && echo "AGENT_NAME=$KONFIG_AGENT_NAME"
    [ -n "${KONFIG_AGENT_FACTS:-}" ] && echo "AGENT_FACTS=$KONFIG_AGENT_FACTS"
  } | $sudo tee /etc/konfig/agent.env >/dev/null
fi

# Everything past here is systemd, and the credentials are already on disk.
#
# This check used to sit *above* the write, so on any host without systemd - a
# mac, an alpine box on OpenRC, a container - the installer took the operator's
# NATS URL and enrolment token, printed the token back as `***`, and exited
# without saving either. The one thing they had supplied was the one thing
# thrown away, and redacted on the way out so it could not even be copied from
# the message. Writing agent.env first costs a non-systemd host nothing and
# leaves it configured.
if ! command -v systemctl >/dev/null 2>&1; then
  echo "systemd not found, so nothing was scheduled to start the agent."
  echo "its configuration is at /etc/konfig/agent.env; run it with:"
  echo "  set -a; . /etc/konfig/agent.env; set +a; $BIN_DIR/konfig-agent"
  exit 0
fi

# The packaged unit, with only ExecStart rewritten for this install prefix.
#
# This used to be a second, hand-written copy that had drifted from
# packaging/konfig-agent.service - and the line it was missing was the one that
# file carries six lines of comment about: without StartLimitIntervalSec=0,
# systemd's default of five starts in ten seconds turns a NATS blip at boot into
# a permanently failed agent that nobody notices until a converge does not land.
# Two sources of truth for one unit means every fix has to be made twice, and
# this one already was not.
$sudo tee /etc/systemd/system/konfig-agent.service >/dev/null <<EOF
[Unit]
Description=konfig agent
Documentation=https://github.com/kontrolplane/konfig
After=network-online.target
Wants=network-online.target
# Never give up on the unit. With systemd's default limit (5 starts in 10s) a
# NATS blip at boot turns into a permanently failed agent that nobody notices
# until a converge does not land. Lives in [Unit], not [Service].
StartLimitIntervalSec=0

[Service]
Type=simple
EnvironmentFile=/etc/konfig/agent.env
ExecStart=$BIN_DIR/konfig-agent
Restart=always
# Back off between restarts rather than systemd's default 100ms.
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

$sudo systemctl daemon-reload
$sudo systemctl enable --now konfig-agent
echo "konfig-agent service started; check: systemctl status konfig-agent"
