#!/bin/sh
# Reload systemd so the shipped unit is visible, and say what to do next.
#
# The unit is deliberately NOT enabled or started here. An agent with no
# NATS_URL and no AGENT_TOKEN cannot do anything but fail, and a package that
# leaves a crash-looping unit behind teaches an operator to ignore
# `systemctl status` on the machine konfig is supposed to be managing.
set -e

if command -v systemctl >/dev/null 2>&1; then
  systemctl daemon-reload >/dev/null 2>&1 || true

  # An upgrade of an already-running agent restarts it into the new binary;
  # a first install leaves it alone, because it has nothing to run on yet.
  if systemctl is-enabled konfig-agent.service >/dev/null 2>&1; then
    systemctl restart konfig-agent.service >/dev/null 2>&1 || true
    exit 0
  fi
fi

cat <<'MESSAGE'
konfig-agent installed.

  1. put the organisation's enrolment details in /etc/konfig/agent.env:

       NATS_URL=nats://<token>@<host>:4222
       AGENT_TOKEN=<org agent token>

  2. systemctl enable --now konfig-agent

The token is used once: the agent then keeps its own identity under
/etc/konfig and presents that afterwards.
MESSAGE
