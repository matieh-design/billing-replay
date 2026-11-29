CREATE TABLE IF NOT EXISTS billing_replay_clock (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  version bigint NOT NULL CHECK (version >= 0)
);

CREATE TABLE IF NOT EXISTS billing_replay_records (
  store text NOT NULL CHECK (store IN ('periods', 'reviews', 'intake', 'imports', 'settings')),
  key_hash bytea NOT NULL,
  row_key text NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY (store, key_hash),
  CHECK (key_hash = sha256(convert_to(row_key, 'UTF8')))
);

CREATE TABLE IF NOT EXISTS billing_replay_blobs (
  hash bytea PRIMARY KEY,
  contents bytea NOT NULL CHECK (octet_length(contents) BETWEEN 1 AND 524288),
  CHECK (hash = sha256(contents))
);

-- Published evidence is separate from the editable workspace. Only the release
-- importer writes these rows. The application API exposes reads only.
CREATE TABLE IF NOT EXISTS billing_replay_assets (
  path text PRIMARY KEY,
  contents bytea NOT NULL,
  digest bytea GENERATED ALWAYS AS (sha256(contents)) STORED
);
