-- All prices are US dollars. All times are milliseconds since 1970; durations are milliseconds.
CREATE TABLE players (
  id TEXT PRIMARY KEY, env TEXT NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  country TEXT, device TEXT, lang TEXT, referrer TEXT, currency TEXT, streak INTEGER, lifetime_games INTEGER
) WITHOUT ROWID;

CREATE TABLE games (
  id TEXT PRIMARY KEY, player_id TEXT NOT NULL, env TEXT NOT NULL, session_id TEXT, mode TEXT NOT NULL, daily_date TEXT,
  status TEXT NOT NULL, score INTEGER NOT NULL, max_score INTEGER NOT NULL, rounds_total INTEGER NOT NULL, rounds_done INTEGER NOT NULL,
  active_ms INTEGER, started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, local_hour INTEGER, resumes INTEGER,
  device TEXT, country TEXT, currency TEXT
) WITHOUT ROWID;
CREATE INDEX games_started ON games (started_at);

CREATE TABLE guesses (
  id TEXT PRIMARY KEY, game_id TEXT NOT NULL, player_id TEXT NOT NULL, env TEXT NOT NULL, mode TEXT NOT NULL, device TEXT,
  round INTEGER NOT NULL, item_id TEXT NOT NULL, title TEXT, category TEXT NOT NULL,
  guess REAL NOT NULL, price REAL NOT NULL, pts INTEGER NOT NULL, pct_off REAL NOT NULL, direction TEXT NOT NULL,
  think_ms INTEGER, first_touch_ms INTEGER, image_ms INTEGER, reveal_ms INTEGER,
  input TEXT, submit TEXT, moves INTEGER, typed INTEGER, currency TEXT, at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX guesses_at ON guesses (at);

CREATE TABLE events (
  id TEXT PRIMARY KEY, player_id TEXT NOT NULL, env TEXT NOT NULL, session_id TEXT, name TEXT NOT NULL, data TEXT, at INTEGER NOT NULL
) WITHOUT ROWID;
