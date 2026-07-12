#!/usr/bin/env bash
# konfig demonstration stack — self-heal show, and a general-purpose playground.
#
# Flagship demonstration: a service dies, and konfig heals it hands-free.
#
#   beacon (agent) sees traefik down
#     -> beacon.service_down event
#       -> reactor matches, re-converges the agent
#         -> desired state says traefik must run -> agent restarts it
#
# No human in the loop.
#
# Usage:
#   ./demonstration/demonstration.sh          run the self-heal demonstration
#   ./demonstration/demonstration.sh up        bring the stack up and leave it running
#   ./demonstration/demonstration.sh down      tear everything down
#
# `up` seeds the same stack but skips the scripted kill, so you can drive it
# yourself for generic testing (auth is on; log in with basic auth):
#
#   konfig login --endpoint http://localhost:8080 --user admin --password admin
#   konfig agents
#   konfig run --agent demonstration-agent ping
set -euo pipefail
cd "$(dirname "$0")"

COMPOSE="docker compose -f compose.yaml -p konfig-demonstration"
ENDPOINT="http://localhost:8080"

# bring_up starts the infra + controlplane, waits for the schema, seeds, then
# starts the agent and gives it a moment to register and converge.
bring_up() {
  echo "==> building and starting nats, postgres, controlplane"
  $COMPOSE up -d --build database messagebus controlplane

  echo "==> waiting for the controlplane to apply the schema"
  for _ in $(seq 1 30); do
    if $COMPOSE exec -T database psql -U konfig -d konfig -c "SELECT 1 FROM reactors LIMIT 1;" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done

  echo "==> seeding org, login user, reactor, and desired state"
  $COMPOSE exec -T database psql -U konfig -d konfig -v ON_ERROR_STOP=1 -f - < seed.sql

  echo "==> starting the agent (registers -> converges: traefik up, beacon armed)"
  $COMPOSE up -d --build demonstration-agent
  sleep 6
}

case "${1:-heal}" in
  down)
    $COMPOSE down -v
    exit 0
    ;;

  up)
    bring_up
    cat <<EOF

================================================================
 Stack is up at ${ENDPOINT} — drive it for generic testing:

   konfig login --endpoint ${ENDPOINT} --user admin --password admin
   konfig agents
   konfig run --agent demonstration-agent ping

 Tear down with: ./demonstration/demonstration.sh down
================================================================
EOF
    exit 0
    ;;

  heal) ;;  # fall through to the scripted demonstration below

  *)
    echo "usage: $0 [up|down]   (no argument runs the self-heal demonstration)" >&2
    exit 2
    ;;
esac

bring_up

echo -n "==> initial traefik state: "
$COMPOSE exec -T demonstration-agent service traefik status || true

echo
echo "================================================================"
echo " KILLING traefik (simulating a crash) — nobody is watching..."
echo "================================================================"
$COMPOSE exec -T demonstration-agent sh -s <<'INNER'
pkill -f /usr/local/bin/traefik-daemon || true
start=$(date +%s%3N)
service traefik status || echo "   -> traefik is DOWN"
echo "   -> watching for the self-heal loop..."
while true; do
  if service traefik status >/dev/null 2>&1; then
    now=$(date +%s%3N)
    echo
    echo "   *** traefik RECOVERED, hands-free, in $((now - start)) ms ***"
    break
  fi
  sleep 0.1
done
INNER

echo
echo "==> what the controlplane did (the reactor firing):"
$COMPOSE logs controlplane 2>&1 | grep -i "reactor" | tail -3

echo
echo "==> tear down with: ./demonstration/demonstration.sh down"
