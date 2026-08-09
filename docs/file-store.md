# File store & git source

Normally you paste a file's body straight into a `file` resource's `content`. The **file store** lets you upload that file once to the org and reference it by name instead. And a **git source** keeps the store in sync from a git repo automatically.

Both features are org-scoped and require authentication (see [Deployment](deployment.md)).

## Referencing stored content

Upload a file to the store, then point a `file` resource at it with `source = "konfig://<name>"`:

```hcl
file "traefik-config" {
  path   = "/etc/traefik/traefik.yml"
  source = "konfig://traefik.yml"       # content comes from the store
}
```

### How resolution works

The content moves by reference, not by value. At converge time the controlplane resolves the source and sends the agent a content **hash** instead of the bytes. The agent fetches the actual content from the controlplane, verifies its sha256, and caches it under the OS user cache directory (`~/.cache/konfig/artifacts` on Linux; override with `KONFIG_CACHE_DIR`). If nothing changed, the next converge is a cache hit and transfers nothing.

The fetch rides the NATS connection the agent already holds (request/reply), so there is no extra port. This mirrors Salt's file server, which ships content over the minion's existing connection with hash-based caching: one transport, one credential.

To inject host-specific values into a file, keep the dynamic parts in the HCL document (`content = "...${hostname}..."`) and use `source` for the static bulk. Artifacts themselves are served verbatim.

## Managing the store

Over the API:

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/files` | List artifacts (metadata) |
| `PUT` | `/files/{name}` | Upload/replace (raw request body) |
| `GET` | `/files/{name}` | Download content |
| `DELETE` | `/files/{name}` | Remove |

From the CLI:

```sh
konfig files put traefik.yml -f ./traefik.yml   # or pipe via stdin
konfig files                                    # list
konfig files get traefik.yml                    # print content
konfig files rm traefik.yml
```

Or from the web client's **files** page.

Artifact names may contain slashes, so a tree of config maps cleanly: `konfig://traefik/dynamic/routers.yml`.

## Git source: config as code

Point an organisation at a git repository and the controlplane polls it, reconciling the org to match the repo. This is **the** way to manage config: [profiles, values, and modules](profiles-values-modules.md), plus [reactors](events.md#reactors), [orchestrations, and schedules](orchestration.md), are declared in the repo and are read-only over the API and web UI. Config is PR-reviewed, not pushed by hand.

```sh
konfig git-source set https://github.com/acme/config.git main
konfig git-source sync        # trigger now, or wait for the poll loop
konfig git-source             # show status (last sha, last sync, errors)
```

A repo has two parts — a `konfig.hcl` **manifest** and a `files/` directory:

```
config.git
├── konfig.hcl                  # profile / value / module blocks (the manifest)
├── profiles/web.hcl            # a profile's document, referenced by document = "..."
├── modules/motd.hcl            # a module's document
└── files/
    ├── traefik.yml             →  konfig://traefik.yml
    └── traefik/
        └── dynamic/routers.yml →  konfig://traefik/dynamic/routers.yml
```

The `konfig.hcl` manifest declares the org's profiles, values, and modules (see [Profiles, values & modules](profiles-values-modules.md) for the block syntax), its runtime behaviour (`reactor`, `orchestration`, and `schedule` blocks; see [Events](events.md#reactors) and [Orchestration](orchestration.md)), and its SSH inventory (`ssh_host` blocks: `address`, `user`, `port`, and `facts`, for hosts managed over SSH rather than with an agent). Each `file`/`module` `document = "..."` points at another `.hcl` file in the repo, kept in its own file so it stays syntax-highlighted and is rendered per agent at converge time. Everything under `files/` becomes a file-store artifact keyed by its path relative to `files/`. A copyable example repo lives at [kontrolplane/konfig-state](https://github.com/kontrolplane/konfig-state).

### Behaviour and limits

- **Poll plus webhook**: the controlplane clones and syncs on a 2-minute interval, and a push can trigger a sync immediately via `POST /git-source/webhook/{secret}` — a capability URL whose secret `konfig git-source` shows, ready to paste into the forge's webhook settings.
- **Converge on sync**: a sync that changed anything converges the org's online agents right away, so a merged PR rolls out in seconds; agents whose effective state didn't change receive nothing (partial dispatch). Set `CONVERGE_ON_SYNC=false` on the controlplane to fall back to the drift check.
- **Authoritative for config**: on each sync the org's profiles/values/modules are reconciled to match `konfig.hcl` — created, updated, and **deleted** to match. Remove a block from the manifest and the next sync removes it from the org.
- **Authoritative for files**: `files/` is reconciled the same way — new and changed artifacts are uploaded, and artifacts the repo no longer carries are pruned. Remove it from git and it is gone.
- **Safe on a broken manifest**: a `konfig.hcl` that fails to parse records an error (visible in `konfig git-source`) and leaves existing config and files untouched — it never wipes on a parse failure.
- **A missing `konfig.hcl` is files-only**: a repo with no manifest syncs `files/` and leaves profiles/values/modules alone (backward compatible).
- **Private repos**: supply credentials in the repository URL.

## Ceiling

Content rides NATS, so it is bounded by the server's `max_payload` (1 MB by default): ample for config artifacts. For multi-MB blobs, the upgrade path is a NATS JetStream Object Store; large external tarballs are better handled by the [`archive`](configuration.md#archive) resource.
