#!/bin/sh
# Clean up once the package's files are gone.
#
# dpkg calls this with "remove" and then, if the operator asked for it, "purge".
# rpm calls it with the number of instances remaining: 0 on an erase, 1 on the
# old package's turn during an upgrade.
#
# This exists because dpkg runs `prerm remove` during a purge, so a purge is
# never visible to preremove.sh - which meant `apt purge konfig-agent` removed
# the agent.env conffile and left the fleet credential on disk.
set -eu

action="${1:-}"

case "$action" in
  upgrade | failed-upgrade | abort-install | abort-upgrade | disappear | 1) exit 0 ;;
esac

if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  # The unit file is gone by now, so systemd is still holding a deleted one:
  # `systemctl status konfig-agent` reports a unit that no longer exists, and a
  # unit that failed on its way out stays in the failed list forever.
  systemctl daemon-reload >/dev/null 2>&1 || true
  systemctl reset-failed konfig-agent.service >/dev/null 2>&1 || true
fi

# The identity key is the durable half of this host's membership of the fleet, so
# a `remove` the operator may be about to undo keeps it: reinstalling must not
# force a re-enrolment, and the controlplane must not see a new agent. `purge`
# says the opposite in as many words, and an ed25519 private key abandoned in
# /etc/konfig on a decommissioned host is a credential nobody is watching.
#
# Only the three files the agent wrote itself. Anything the operator put in
# /etc/konfig - a facts file, facts.d - is theirs, and the rmdir below simply
# declines if any of it is still there.
if [ "$action" = purge ]; then
  rm -f /etc/konfig/agent.key \
    /etc/konfig/agent.credential \
    /etc/konfig/converged.json
  rmdir /etc/konfig 2>/dev/null || true
fi

exit 0
