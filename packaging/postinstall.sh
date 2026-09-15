#!/bin/sh
# Reload systemd so the shipped unit is visible, put a running agent onto the new
# binary, and - only when no agent is running afterwards - say what to do next.
#
# The unit is deliberately NOT enabled or started on a first install. An agent
# with no NATS_URL and no AGENT_TOKEN cannot do anything but fail, and a package
# that leaves a crash-looping unit behind teaches an operator to ignore
# `systemctl status` on the machine konfig is supposed to be managing.
#
# There is deliberately no $1 parsing. dpkg says "configure" and rpm says 1 or 2,
# but neither answers the only question that matters here - is an agent running
# on this host right now - and `is-active` answers it identically for both.
set -eu

# The identity key, the issued credential and the converged-state marker live
# here at 0600, and the directory holding them is meant to be 0700. The agent's
# own os.MkdirAll(0700) cannot lower the mode of a directory that already exists,
# so unless this does it a host keeps whatever mode nfpm or install.sh left.
if [ -d /etc/konfig ]; then
  chmod 0700 /etc/konfig
else
  install -d -m 0700 /etc/konfig
fi
if [ -e /etc/konfig/agent.env ]; then
  chmod 0600 /etc/konfig/agent.env
fi

# A host converted from the curl installer still has a unit in
# /etc/systemd/system, which outranks the packaged one and still points at
# /usr/local/bin/konfig-agent - so from here on every upgrade installs a binary
# that is never executed, silently, because the restart below succeeds.
if [ -e /etc/systemd/system/konfig-agent.service ]; then
  echo "warning: /etc/systemd/system/konfig-agent.service overrides the packaged unit" >&2
  echo "         and still points at the install.sh binary, so this package's" >&2
  echo "         konfig-agent is installed but not running. To finish the move:" >&2
  echo "           systemctl disable --now konfig-agent" >&2
  echo "           rm /etc/systemd/system/konfig-agent.service /usr/local/bin/konfig-agent" >&2
  echo "           systemctl daemon-reload && systemctl enable --now konfig-agent" >&2
fi

# systemctl existing is not systemd running: a chroot or an image build can have
# the binary with no bus to talk to. /run/systemd/system is the documented test,
# and using it makes the skip deliberate rather than a suppressed error.
if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  systemctl daemon-reload || true

  # Restart exactly the agents that were already running.
  #
  # Not the ones that merely happen to be enabled: an operator who ran
  # `systemctl start` without `enable` failed that gate, so nothing restarted and
  # the host kept running the *deleted* old binary until its next reboot - a
  # silent no-op upgrade. And not the ones that are enabled but deliberately
  # stopped, which `restart` would have resurrected on a host somebody had
  # drained on purpose. `is-active` is the question actually being asked.
  if systemctl is-active --quiet konfig-agent.service; then
    systemctl restart konfig-agent.service || {
      # The one case where an operator most needs to know - the new binary will
      # not start - used to produce a clean `apt upgrade` and a dead agent.
      # Reported, but never fatal: a postinstall that exits non-zero leaves the
      # package half-configured.
      echo "warning: konfig-agent did not restart into the new binary" >&2
      echo "         check: systemctl status konfig-agent" >&2
    }
    exit 0
  fi
fi

cat <<'MESSAGE'
konfig-agent is installed but not running.

  1. put the organisation's enrolment details in /etc/konfig/agent.env
     (already installed, mode 0600, with both keys commented out):

       NATS_URL=nats://<token>@<host>:4222
       AGENT_TOKEN=<org agent token>

  2. systemctl enable --now konfig-agent

The token is used once: the agent then keeps its own identity under
/etc/konfig and presents that afterwards.
MESSAGE
