CREATE TABLE IF NOT EXISTS access_keys (
 id TEXT PRIMARY KEY NOT NULL,
 label TEXT NOT NULL COLLATE NOCASE UNIQUE,
 verifier TEXT UNIQUE NOT NULL,
 active INTEGER NOT NULL DEFAULT 1,
 revision INTEGER NOT NULL DEFAULT 1,
 created INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS sessions (
 token TEXT PRIMARY KEY NOT NULL,
 key_id TEXT NOT NULL,
 revision INTEGER NOT NULL,
 expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS attempts (
 bucket TEXT PRIMARY KEY NOT NULL,
 hits INTEGER NOT NULL,
 expires INTEGER NOT NULL
);
