// What every demonstration host must look like: traefik configured, running,
// and watched.
//
// There is deliberately no `package "traefik"` block, unlike the example in the
// root README. Debian bookworm ships no traefik package, so `ensure = "present"`
// would fail this converge before it ever reached the service resource and the
// demonstration would never heal. demonstration/Dockerfile bakes the daemon and
// its SysV init script into the image instead. Everything below is a real
// resource, converged by the real agent through the real code path.

// Converged with its mode and ownership, and watched by the service below, so
// editing this content and letting the sync land restarts traefik - the other
// thing the stack is worth driving by hand.
file "traefik_config" {
  path    = "/etc/traefik/traefik.yml"
  mode    = "0644"
  owner   = "root"
  group   = "root"
  content = <<-EOT
    # Managed by konfig. Edit demonstration/konfig-state/profiles/traefik.hcl.
    entryPoints:
      web:
        address: ":80"
  EOT
}

// `enabled` is deliberately unset.
//
// This image has no systemd and no chkconfig, and konfig will not guess at boot
// persistence it cannot read: on a SysV host `enablement` reports "no
// boot-persistence command konfig knows" (internal/agent/service.go:344-347),
// and an *explicit* `enabled = true` against that is a hard error rather than a
// no-op - "boot persistence cannot be read on this host"
// (internal/agent/service.go:430-434). An unset `enabled` is only an implication
// of `ensure`, so the host is left alone and the converge succeeds. A real
// systemd host is where `enabled = true` belongs.
service "traefik" {
  ensure = "running"
  watch = [
    file.traefik_config
  ]
}

// The trigger. A `service` beacon polls the init system for traefik and emits
// `beacon.service_down` on a confirmed transition to stopped: a baseline
// observation first, then confirmationsRequired = 2 consecutive polls that
// agree (internal/agent/beacon.go:60), so a single flap or one slow probe is
// absorbed rather than converging the fleet.
//
// interval = 2 instead of the 10s default (defaultBeaconInterval,
// internal/agent/beacon.go:21). That one line is what sets the headline number:
// detection takes between one and two intervals, so it is 2-4s here against
// 10-20s on the default, and the event hop plus a full converge adds the rest -
// 3-6s end to end, measured over six cold runs. A real fleet keeps the default
// and trades that latency against polling every watched service on every host
// every two seconds.
beacon "traefik_down" {
  type     = "service"
  service  = "traefik"
  interval = 2
}
