PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS player_profiles (
  id TEXT PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  is_claimed INTEGER NOT NULL DEFAULT 0 CHECK (is_claimed IN (0,1)),
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  claimed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_players_owner ON player_profiles(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_players_name ON player_profiles(display_name);

CREATE TABLE IF NOT EXISTS player_claim_codes (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES player_profiles(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_claim_player ON player_claim_codes(player_id);

CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  public_code TEXT NOT NULL UNIQUE,
  sport TEXT NOT NULL CHECK (sport IN ('cricket','football','basketball','badminton','table_tennis')),
  title TEXT NOT NULL,
  created_by_user_id TEXT NOT NULL REFERENCES users(id),
  verifier_user_id TEXT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','pending_verification','verified','disputed','provisional')),
  result_json TEXT,
  completed_at TEXT,
  verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_matches_status ON matches(status);
CREATE INDEX IF NOT EXISTS idx_matches_creator ON matches(created_by_user_id);
CREATE INDEX IF NOT EXISTS idx_matches_verifier ON matches(verifier_user_id);

CREATE TABLE IF NOT EXISTS match_participants (
  id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES player_profiles(id),
  team_key TEXT NOT NULL,
  stats_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(match_id, player_id)
);
CREATE INDEX IF NOT EXISTS idx_participants_player ON match_participants(player_id);
CREATE INDEX IF NOT EXISTS idx_participants_match ON match_participants(match_id);

CREATE TABLE IF NOT EXISTS match_verifications (
  id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL CHECK (decision IN ('confirm','dispute')),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(match_id, user_id)
);


CREATE TABLE IF NOT EXISTS match_player_verifications (
  id TEXT PRIMARY KEY,
  match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES player_profiles(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL CHECK (decision IN ('confirm','dispute')),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(match_id, player_id)
);
CREATE INDEX IF NOT EXISTS idx_match_player_verifications_match
  ON match_player_verifications(match_id);
CREATE INDEX IF NOT EXISTS idx_match_player_verifications_user
  ON match_player_verifications(user_id);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  details_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity_type, entity_id);
-- SupShot server-side match telemetry

CREATE TABLE IF NOT EXISTS match_telemetry_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sport TEXT NOT NULL DEFAULT 'cricket'
    CHECK (sport = 'cricket'),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','closed','invalid')),
  invalid_reason TEXT,
  created_at TEXT NOT NULL
    DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  closed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_telemetry_user
  ON match_telemetry_sessions(user_id);

CREATE TABLE IF NOT EXISTS match_telemetry_events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL
    REFERENCES match_telemetry_sessions(id) ON DELETE CASCADE,
  sequence_no INTEGER NOT NULL,
  event_type TEXT NOT NULL
    CHECK (event_type IN ('delivery','undo','redo','end')),
  delivery_ref TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  received_at TEXT NOT NULL
    DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(session_id, sequence_no)
);

CREATE INDEX IF NOT EXISTS idx_telemetry_events_session
  ON match_telemetry_events(session_id, sequence_no);
-- Prevent a telemetry session from being reused
CREATE TABLE IF NOT EXISTS match_telemetry_claims (
  session_id TEXT PRIMARY KEY
    REFERENCES match_telemetry_sessions(id),
  match_id TEXT NOT NULL UNIQUE
    REFERENCES matches(id),
  claimed_at TEXT NOT NULL
    DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);