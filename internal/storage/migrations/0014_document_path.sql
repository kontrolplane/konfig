-- Where a read-only object is declared.
--
-- The console asserts "managed as code in your git source" as prose on some list
-- pages and nowhere on the detail pages - which is exactly where an operator is
-- looking at a document wondering where the edit button went. Persisting the
-- path the manifest declared turns that from a limitation into an answer:
-- "declared in profiles/web.hcl", as a link to the repo at the synced commit.
--
-- Nullable: an object reconciled before this column existed has no recorded
-- path, and the next sync fills it in.
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS document_path TEXT NOT NULL DEFAULT '';
ALTER TABLE modules  ADD COLUMN IF NOT EXISTS document_path TEXT NOT NULL DEFAULT '';
