# File store & git source

Instead of pasting a file's body into a `file` resource's `content`, upload it once to the org **file store** and reference it by name. A repo of files can be synced into the store automatically with a **git source**.

Both features are org-scoped and require authentication (see [Deployment](deployment.md)).

## Referencing stored content

A `file` resource points at a stored artifact with `source = "konfig://<name>"`:

```hcl
file "traefik-config" {
  path   = "/etc/traefik/traefik.yml"
  source = "konfig://traefik.yml"       # content comes from the store
}
```

### How resolution works

The controlplane resolves the source at converge time and dispatches it to the agent as a content **hash**, not the bytes. The agent fetches the content from the controlplane **over NATS request/reply** (the same connection it already holds: no extra port), verifies the sha256, and caches it under `~/.cache/konfig/artifacts`. An unchanged converge is a cache hit and transfers nothing.

This design mirrors Salt's file server, which ships content over the minion's existing connection with hash-based caching: one transport, one credential.

To inject host-specific values into a file, keep the file's dynamic parts in the HCL document (`content = "...${hostname}..."`) and use `source` for the static bulk; artifacts themselves are served verbatim.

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

Point an organisation at a git repository and the controlplane syncs the repo's `files/` directory into the file store on a poll, so artifacts are PR-reviewed rather than pushed by hand.

```sh
konfig git-source set https://github.com/acme/config.git main
konfig git-source sync        # trigger now, or wait for the poll loop
konfig git-source             # show status (last sha, last sync, errors)
```

Each file under `files/` becomes an artifact keyed by its path relative to `files/`:

```
config.git
└── files/
    ├── traefik.yml              →  konfig://traefik.yml
    └── traefik/
        └── dynamic/routers.yml  →  konfig://traefik/dynamic/routers.yml
```

### Behaviour and limits

- **Poll-based**: the controlplane clones and syncs on an interval; there is no webhook yet.
- **Additive**: files removed from the repo are not pruned from the store.
- **`files/` only**: profiles and modules are not synced from git (they carry selectors/parameters that need a manifest format).
- **Private repos**: supply credentials in the repository URL.

## Ceiling

Content rides NATS, so it is bounded by the server's `max_payload` (1 MB by default): ample for config artifacts. For multi-MB blobs, the upgrade path is a NATS JetStream Object Store; large external tarballs are better handled by the [`archive`](configuration.md#archive) resource.
