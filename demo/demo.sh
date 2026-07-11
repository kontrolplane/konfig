#!/usr/bin/env bash
# Flagship demo: a service dies, and konfig heals it hands-free.
#
#   beacon (agent) sees traefik down
#     -> beacon.service_down event
#       -> reactor matches, re-converges the agent
#         -> desired state says traefik must run -> agent restarts it
#
# No human in the loop. Run: ./demo/demo.sh   (teardown: ./demo/demo.sh down)
set -euo pipefail
cd "$(dirname "$0")"

COMPOSE="docker compose -f compose.yaml -p konfig-demo"

if [ "${1:-}" = "down" ]; then
  $COMPOSE down -v
  exit 0
fi

echo "==> building and starting nats, postgres, controlplane"
$COMPOSE up -d --build database messagebus controlplane

echo "==> waiting for the controlplane to apply the schema"
for _ in $(seq 1 30); do
  if $COMPOSE exec -T database psql -U konfig -d konfig -c "SELECT 1 FROM reactors LIMIT 1;" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo "==> seeding org, reactor, and desired state"
$COMPOSE exec -T database psql -U konfig -d konfig -v ON_ERROR_STOP=1 -f - < seed.sql

echo "==> starting the demo agent (registers -> converges: traefik up, beacon armed)"
$COMPOSE up -d --build demo-agent
sleep 6

echo -n "==> initial traefik state: "
$COMPOSE exec -T demo-agent service traefik status || true

echo
echo "================================================================"
echo " KILLING traefik (simulating a crash) — nobody is watching..."
echo "================================================================"
$COMPOSE exec -T demo-agent sh -s <<'INNER'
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
echo "==> tear down with: ./demo/demo.sh down"
