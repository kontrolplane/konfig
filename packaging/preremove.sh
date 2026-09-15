#!/bin/sh
# Stop the agent before its binary goes away - and only then.
#
# Both package managers run this on the way through an upgrade too, and stopping
# the agent there would take the fleet offline one host at a time on the very
# operation konfig is meant to make routine. On rpm this script runs *after* the
# new package's %post has already restarted the agent, so a missed guard here
# stops an agent nothing will start again. The postinstall restarts it instead.
set -eu

# A whitelist, not a blacklist.
#
# dpkg also calls prerm with "deconfigure" and "failed-upgrade", and the previous
# `case upgrade | 1` let both of those fall through to the disable below - which
# drops the host out of the fleet, permanently, from an operation that was
# supposed to be reversible. An empty $1 did the same. Only a real removal gets
# past here: dpkg's "remove" (which a purge runs first), and rpm's count of
# instances that will remain, 0 on an erase and 1 on an upgrade.
case "${1:-}" in
  remove | 0) ;;
  *) exit 0 ;;
esac

# systemctl existing is not systemd running; see the same test in postinstall.sh.
if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  systemctl stop konfig-agent.service >/dev/null 2>&1 || true
  # --no-reload because the unit file is still on disk at this point. The
  # postremove reloads once the package's files are actually gone.
  systemctl disable --no-reload konfig-agent.service >/dev/null 2>&1 || true
fi

exit 0
