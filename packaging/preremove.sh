#!/bin/sh
# Stop the agent before its binary goes away.
#
# Only on an actual removal. Both package managers run this on the way through
# an upgrade too, and stopping the agent there would take the fleet offline one
# host at a time on the very operation konfig is meant to make routine - the
# postinstall restarts it into the new binary instead.
set -e

# dpkg passes "remove"/"upgrade"; rpm passes a count of remaining installs, 0 on
# a real removal.
case "${1:-}" in
  upgrade | 1) exit 0 ;;
esac

if command -v systemctl >/dev/null 2>&1; then
  systemctl stop konfig-agent.service >/dev/null 2>&1 || true
  systemctl disable konfig-agent.service >/dev/null 2>&1 || true
fi
