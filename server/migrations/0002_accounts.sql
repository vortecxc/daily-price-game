-- Player accounts. Google's account number is the only thing kept from Google: no name, email or photo.
-- Nothing here is connected to the anonymous gameplay records in 0001.
CREATE TABLE accounts (
  id TEXT PRIMARY KEY, google_id TEXT NOT NULL UNIQUE, nickname TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  progress TEXT NOT NULL DEFAULT '{}', version INTEGER NOT NULL DEFAULT 0
);

-- One row per signed-in browser. Only a hash of the cookie is kept, so a copy of this table can't be used to sign in.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX sessions_account ON sessions (account_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);
