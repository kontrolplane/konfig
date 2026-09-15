// The demonstration organisation's entire configuration.
//
// The controlplane clones this directory and reconciles the organisation to
// match it on every sync (internal/controlplane/gitsync). That is the only way
// configuration reaches konfig - it cannot be written over the API or the
// console - so a self-contained demonstration has to ship a repository, not a
// pile of INSERTs. compose.yaml's `config-source` service turns this directory
// into one and GIT_SOURCE_URL points the controlplane at it, which is why this
// demonstration needs no external repo and no network beyond the image pulls.

// One profile, applied to every agent in the organisation: with no
// `requirement` block the selector is empty, and an empty selector matches
// everything. A real fleet writes `requirement { fact = "role" ... }` here; the
// demonstration has exactly one host, so there is nothing to select between.
profile "traefik" {
  priority = 10
  document = "profiles/traefik.hcl"
}

// The second half of the self-heal loop. The beacon in profiles/traefik.hcl
// emits `beacon.service_down` when traefik stops answering; this reactor turns
// that event into a converge of the agent that raised it, and the converge puts
// traefik back because the profile says it must be running.
//
// `action = "converge"` re-applies the host's whole desired state rather than
// restarting one named service. That is the point of the demonstration: konfig
// heals drift by reasserting what the host should look like, it does not run a
// scripted repair for a failure somebody predicted.
//
// Firing is rate-limited per reactor-and-agent by reactor.Cooldown
// (5s, internal/controlplane/reactor/reactor.go:42). The cooldown suppresses a
// second firing, it does not delay the first, so it adds nothing to the healing
// time measured below.
reactor "self-heal-traefik" {
  category = "beacon"
  event    = "service_down"
  action   = "converge"
}
