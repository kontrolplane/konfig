#!/usr/bin/env bash
# konfig demonstration stack: self-heal show, and a general-purpose playground.
#
# Flagship demonstration: a service dies, and konfig heals it hands-free.
#
#   beacon (agent) sees traefik down
#     -> beacon.service_down event
#     -> reactor matches, re-converges the agent
#     -> desired state says traefik must run -> agent restarts it
#
# No human in the loop.
#
# Everything the loop needs is in this directory. konfig-state/ is a real config
# repository (konfig.hcl plus profiles/traefik.hcl) that compose turns into a git
# repo and the controlplane clones, so a clean clone of konfig is the only input:
# no external repository, no GitHub app, no .env.
#
# Usage:
#   ./demonstration/demonstration.sh           run the self-heal demonstration
#   ./demonstration/demonstration.sh up        bring the stack up and leave it running
#   ./demonstration/demonstration.sh down      tear everything down
#
# `up` seeds the same stack but skips the scripted kill, so you can drive it
# yourself for generic testing (auth is on; log in with basic auth):
#
#   konfig login --endpoint http://localhost:8080 --user admin --password admin
#   konfig agents
#   konfig run --fact os=linux ping
#
# Environment:
#   KEEP=1     leave the stack running when the demonstration fails, so there is
#              something left to read `docker compose logs` out of.
set -euo pipefail
cd "$(dirname "$0")"

COMPOSE=(docker compose -f compose.yaml -p konfig-demonstration)
ENDPOINT="http://localhost:8080"
AGENT="demonstration-agent"
ORG="00000000-0000-0000-0000-0000000000de"

# How long each wait may take before the script gives up and says which one
# failed. Every one of these used to be a fixed `sleep`, which is the same bet
# made silently: that a cold `go build` on somebody else's laptop finishes in the
# time it takes on yours.
BOOT_TIMEOUT=180   # image builds are in here
SYNC_TIMEOUT=120
HEAL_TIMEOUT=60

# ---------------------------------------------------------------- prerequisites

require() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "error: $1 is not on PATH; this demonstration needs $2" >&2
    exit 1
  }
}

check_prerequisites() {
  require docker "docker and the compose plugin"
  if ! docker compose version >/dev/null 2>&1; then
    echo "error: 'docker compose' is not available (this needs Compose v2, not docker-compose)" >&2
    exit 1
  fi
  if ! docker info >/dev/null 2>&1; then
    echo "error: the docker daemon is not reachable; start Docker and try again" >&2
    exit 1
  fi
  # Published on the host, so a stack already listening there would silently
  # answer the CLI instead of this one.
  if command -v nc >/dev/null 2>&1 && nc -z localhost 8080 >/dev/null 2>&1; then
    echo "error: something is already listening on localhost:8080." >&2
    echo "       stop it, or run './demonstration/demonstration.sh down' if it is a previous run." >&2
    exit 1
  fi
}

# ------------------------------------------------------------------- teardown

# Armed for the whole scripted run and disarmed on success, so a failed wait, a
# failed build, or a Ctrl-C in the middle of the heal loop all leave the same
# clean machine rather than four containers and a volume nobody remembers.
CLEANED=""
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  [ -n "$CLEANED" ] && exit "$status"
  CLEANED=1
  echo
  if [ "${KEEP:-}" = "1" ]; then
    echo "==> failed (exit $status); KEEP=1, so the stack is still up. Read it with:"
    echo "      docker compose -f demonstration/compose.yaml -p konfig-demonstration logs"
    echo "    and tear it down with: ./demonstration/demonstration.sh down"
  else
    echo "==> failed or interrupted (exit $status); tearing the stack down."
    echo "    re-run with KEEP=1 to keep it up and read the logs."
    "${COMPOSE[@]}" down -v >/dev/null 2>&1 || true
  fi
  exit "$status"
}

# ------------------------------------------------------------- polling helpers

# wait_until polls a command until it succeeds, printing a dot a second so a
# ninety-second image build does not look like a hang, and failing with the name
# of what it was waiting for rather than with whatever error came next.
#
#   wait_until <seconds> "<what>" <command...>
wait_until() {
  local timeout=$1 what=$2
  shift 2
  local deadline=$((SECONDS + timeout))
  printf '    waiting for %s ' "$what"
  while :; do
    if "$@" >/dev/null 2>&1; then
      printf ' ok\n'
      return 0
    fi
    if [ "$SECONDS" -ge "$deadline" ]; then
      printf ' TIMED OUT after %ss\n' "$timeout"
      echo "error: gave up waiting for ${what}." >&2
      echo "       last 20 lines of the controlplane log:" >&2
      "${COMPOSE[@]}" logs --tail 20 controlplane >&2 2>&1 || true
      return 1
    fi
    printf '.'
    sleep 1
  done
}

# psql_true runs a query in the database container and succeeds only when it
# returns at least one row.
psql_true() {
  local query=$1
  local out
  out=$("${COMPOSE[@]}" exec -T database \
        psql -U konfig -d konfig -tAc "$query" 2>/dev/null) || return 1
  [ -n "$(printf '%s' "$out" | tr -d '[:space:]')" ]
}

traefik_running() {
  "${COMPOSE[@]}" exec -T "$AGENT" service traefik status >/dev/null 2>&1
}

# ------------------------------------------------------------------- bring up

bring_up() {
  echo "==> building and starting nats, postgres, the config repo, and the controlplane"
  echo "    (first run compiles the controlplane and the agent; this is the slow part)"
  "${COMPOSE[@]}" up -d --build database messagebus config-source controlplane

  echo "==> waiting for the controlplane to apply the schema"
  wait_until "$BOOT_TIMEOUT" "the konfig schema" \
    psql_true "SELECT 1 FROM reactors LIMIT 1"

  echo "==> seeding the organisation and the admin login (nothing else: see seed.sql)"
  "${COMPOSE[@]}" exec -T database \
    psql -U konfig -d konfig -v ON_ERROR_STOP=1 -f - < seed.sql

  echo "==> waiting for the controlplane to clone konfig-state and reconcile the org"
  echo "    (this is where the profile, the beacon and the reactor come from)"
  wait_until "$SYNC_TIMEOUT" "the traefik profile" \
    psql_true "SELECT 1 FROM profiles WHERE organisation_id = '$ORG' AND name = 'traefik'"
  wait_until "$SYNC_TIMEOUT" "the self-heal reactor" \
    psql_true "SELECT 1 FROM reactors WHERE organisation_id = '$ORG' AND name = 'self-heal-traefik'"

  echo "==> starting the agent (registers -> converges: traefik up, beacon armed)"
  "${COMPOSE[@]}" up -d --build "$AGENT"
  wait_until "$BOOT_TIMEOUT" "the agent to enrol" \
    psql_true "SELECT 1 FROM agents WHERE id = '$AGENT'"

  # The converge is what starts traefik, so traefik answering is the proof that
  # the profile reached this host - not a guess at how long a converge takes.
  wait_until "$SYNC_TIMEOUT" "the first converge to start traefik" traefik_running
}

# ------------------------------------------------------------------ subcommands

case "${1:-heal}" in
  down)
    check_prerequisites
    "${COMPOSE[@]}" down -v
    exit 0
    ;;

  up)
    check_prerequisites
    trap cleanup EXIT INT TERM
    bring_up
    trap - EXIT INT TERM
    cat <<EOF

================================================================
 Stack is up at ${ENDPOINT}, so drive it for generic testing:

   konfig login --endpoint ${ENDPOINT} --user admin --password admin
   konfig agents
   konfig run --fact os=linux ping

 The config it is running is ./demonstration/konfig-state. Edit it,
 re-run 'docker compose -f demonstration/compose.yaml -p konfig-demonstration
 up config-source', and the next sync (<=2 min) rolls it out.

 Tear down with: ./demonstration/demonstration.sh down
================================================================
EOF
    exit 0
    ;;

  # fall through to the scripted demonstration below
  heal) ;;

  *)
    echo "usage: $0 [up|down]   (no argument runs the self-heal demonstration)" >&2
    exit 2
    ;;
esac

# ---------------------------------------------------------- the demonstration

check_prerequisites
trap cleanup EXIT INT TERM

bring_up

echo
echo "================================================================"
echo " What is now running, and what to watch"
echo "================================================================"
echo " host        : the ${AGENT} container, running traefik under SysV init"
echo " config      : ./demonstration/konfig-state (cloned by the controlplane)"
echo "   profile   : traefik  - the file, and 'service traefik { ensure = running }'"
echo "   beacon    : traefik_down - polls the service every 2s"
echo "   reactor   : self-heal-traefik - beacon.service_down -> converge"
echo
echo -n " traefik right now: "
"${COMPOSE[@]}" exec -T "$AGENT" service traefik status || true
echo
echo " Expect the heal to take 2-4 seconds, and here is the whole of why:"
echo "   the beacon needs one poll to notice traefik is gone and a second,"
echo "   one interval later, to confirm it (confirmationsRequired = 2,"
echo "   internal/agent/beacon.go:60), so detection alone is 1-2 intervals."
echo "   konfig-state sets interval = 2s; the 10s default would make this"
echo "   10-20s. The reactor's 5s cooldown suppresses a *second* firing and"
echo "   does not delay the first, and the converge itself is milliseconds."

# The one wait that cannot be polled from outside: the beacon's baseline is
# private state in the agent (internal/agent/beacon.go:218-222). It matters more
# than it looks. The first observation of a beacon is only recorded, never
# reported - so if the kill below landed before that first poll, the beacon would
# baseline on "traefik is down", never see a transition, and the demonstration
# would hang until the 5-minute drift sweep fixed it silently. The baseline is
# taken within one beaconTick (250ms) of the converge that armed it; three
# seconds is that with room to spare.
echo
echo "==> letting the beacon take its baseline (one poll of traefik up)"
sleep 3

echo
echo "================================================================"
echo " KILLING traefik (simulating a crash), nobody is watching..."
echo "================================================================"
"${COMPOSE[@]}" exec -T "$AGENT" sh -s "$HEAL_TIMEOUT" <<'INNER'
set -eu
timeout=$1
pkill -f /usr/local/bin/traefik-daemon || true
start=$(date +%s%3N)
service traefik status || echo "   -> traefik is DOWN, and nothing has been told to fix it"
echo "   -> watching for the self-heal loop..."
deadline=$((start + timeout * 1000))
while :; do
  if service traefik status >/dev/null 2>&1; then
    now=$(date +%s%3N)
    echo
    echo "   *** traefik RECOVERED, hands-free, in $((now - start)) ms ***"
    exit 0
  fi
  now=$(date +%s%3N)
  if [ "$now" -ge "$deadline" ]; then
    echo
    echo "   !!! traefik did NOT recover within ${timeout}s" >&2
    exit 1
  fi
  sleep 0.1
done
INNER

echo
echo "==> what the controlplane did, in its own words:"
# `|| true` because this is narration, not a check: an empty grep exits 1, and
# under `set -o pipefail` that used to kill the script on the last line of a
# demonstration that had already succeeded.
"${COMPOSE[@]}" logs controlplane 2>&1 \
  | grep -iE "reactor|converge|sync" \
  | tail -5 || true

echo
echo "==> the event trail is queryable too:"
echo "      konfig login --endpoint ${ENDPOINT} --user admin --password admin"
echo "      konfig jobs          # the converge, and 'reactor' as its trigger"
echo "      konfig audit         # the same thing, attributed"
echo
echo "==> the stack is still up. Tear it down with:"
echo "      ./demonstration/demonstration.sh down"

# Success: disarm the trap so the stack survives for poking at.
trap - EXIT INT TERM
