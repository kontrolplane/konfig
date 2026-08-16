-- A GitHub App installation the controlplane uses to clone this org's private
-- config repo. 0 means no installation (public repo or local path); a non-zero
-- id means the sync fetches a short-lived installation token to clone with.
ALTER TABLE git_sources
    ADD COLUMN IF NOT EXISTS github_installation_id BIGINT NOT NULL DEFAULT 0;
