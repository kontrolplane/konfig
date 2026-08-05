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

The content moves by reference, not by value. At converge time the controlplane resolves the source and sends the agent a content **hash** instead of the bytes. The agent fetches the actual content from the controlplane, verifies its sha256, and caches it under `~/.cache/konfig/artifacts`. If nothing changed, the next converge is a cache hit and transfers nothing.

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

Point an organisation at a git repository and the controlplane polls it, reconciling the org to match the repo. This is **the** way to manage config: [profiles, values, and modules](profiles-values-modules.md) are declared in the repo and are read-only over the API and web UI. Config is PR-reviewed, not pushed by hand.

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

The `konfig.hcl` manifest declares the org's profiles, values, and modules; see [Profiles, values & modules](profiles-values-modules.md) for the block syntax. Each `file`/`module` `document = "..."` points at another `.hcl` file in the repo, kept in its own file so it stays syntax-highlighted and is rendered per agent at converge time. Everything under `files/` becomes a file-store artifact keyed by its path relative to `files/`. A copyable example repo lives at [kontrolplane/konfig-state](https://github.com/kontrolplane/konfig-state).

### Behaviour and limits

- **Poll-based**: the controlplane clones and syncs on an interval; there is no webhook yet.
- **Authoritative for config**: on each sync the org's profiles/values/modules are reconciled to match `konfig.hcl` — created, updated, and **deleted** to match. Remove a block from the manifest and the next sync removes it from the org.
- **Safe on a broken manifest**: a `konfig.hcl` that fails to parse records an error (visible in `konfig git-source`) and leaves existing config untouched — it never wipes on a parse failure.
- **A missing `konfig.hcl` is files-only**: a repo with no manifest syncs `files/` and leaves profiles/values/modules alone (backward compatible).
- **Additive for files**: files removed from the repo are not pruned from the store.
- **Private repos**: supply credentials in the repository URL.

## Ceiling

Content rides NATS, so it is bounded by the server's `max_payload` (1 MB by default): ample for config artifacts. For multi-MB blobs, the upgrade path is a NATS JetStream Object Store; large external tarballs are better handled by the [`archive`](configuration.md#archive) resource.
