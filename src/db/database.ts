import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createRequire } from "node:module";

// Resolve the Node-only builtin directly when a test runner transforms ESM.
const { DatabaseSync } = createRequire(import.meta.url)(
  "node:sqlite",
) as typeof import("node:sqlite");

export function openDatabase(path: string, storageBytes?: number) {
  if (path !== ":memory:")
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: true });
  try {
    db.exec("PRAGMA busy_timeout = 3000");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("BEGIN IMMEDIATE");
    const version = db.prepare("PRAGMA user_version").get()?.user_version;
    if (version === 0) {
      db.exec(`
        CREATE TABLE endpoints (
          id TEXT PRIMARY KEY NOT NULL,
          created_at TEXT NOT NULL
        ) STRICT;

        CREATE INDEX endpoints_recent ON endpoints (created_at DESC, id DESC);

        CREATE TABLE requests (
          sequence INTEGER PRIMARY KEY,
          id TEXT NOT NULL UNIQUE,
          endpoint_id TEXT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
          received_at TEXT NOT NULL,
          method TEXT NOT NULL,
          path TEXT NOT NULL,
          raw_query TEXT,
          headers TEXT NOT NULL,
          trailers TEXT NOT NULL,
          content_type TEXT,
          body BLOB NOT NULL
        ) STRICT;

        CREATE INDEX requests_recent ON requests (endpoint_id, sequence DESC);

        PRAGMA user_version = 1;
      `);
    } else if (version !== 1 && version !== 2 && version !== 3) {
      throw new Error("Unsupported database schema version");
    }
    if (version === 0 || version === 1) {
      db.exec(`
        CREATE TABLE endpoint_responses (
          endpoint_id TEXT PRIMARY KEY NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
          configuration TEXT NOT NULL
        ) STRICT;
        CREATE INDEX requests_by_method ON requests (endpoint_id, method, sequence DESC);
        CREATE INDEX requests_by_date ON requests (endpoint_id, received_at);
        CREATE TABLE replay_attempts (
          sequence INTEGER PRIMARY KEY,
          id TEXT NOT NULL UNIQUE,
          endpoint_id TEXT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
          request_id TEXT NOT NULL,
          destination_origin TEXT NOT NULL,
          method TEXT NOT NULL,
          attempted_at TEXT NOT NULL,
          elapsed_ms INTEGER NOT NULL,
          status INTEGER,
          response_bytes INTEGER NOT NULL,
          error TEXT
        ) STRICT;
        CREATE INDEX replays_recent ON replay_attempts(endpoint_id, request_id, sequence DESC);
        PRAGMA user_version = 2;
      `);
    }
    if (version === 0 || version === 1 || version === 2) {
      db.exec(`
        CREATE TABLE users (
          id TEXT PRIMARY KEY NOT NULL, email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL, created_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE sessions (
          token_hash TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX sessions_expiry ON sessions(expires_at);
        CREATE INDEX sessions_user ON sessions(user_id, created_at);
        CREATE TABLE password_resets (
          token_hash TEXT PRIMARY KEY NOT NULL,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX password_resets_user ON password_resets(user_id);
        CREATE INDEX password_resets_expiry ON password_resets(expires_at);
        ALTER TABLE endpoints ADD COLUMN owner_id TEXT REFERENCES users(id);
        ALTER TABLE endpoints ADD COLUMN receiver_id TEXT;
        UPDATE endpoints SET receiver_id = id;
        CREATE UNIQUE INDEX endpoints_receiver ON endpoints(receiver_id);
        CREATE INDEX endpoints_owner ON endpoints(owner_id, created_at DESC, id DESC);
        CREATE INDEX requests_expiry ON requests(received_at);
        CREATE INDEX replay_expiry ON replay_attempts(attempted_at);
        PRAGMA user_version = 3;
      `);
    }
    db.exec("COMMIT");
    if (storageBytes !== undefined) {
      const size = Number(db.prepare("PRAGMA page_size").get()?.page_size);
      db.exec(`PRAGMA max_page_count = ${Math.floor(storageBytes / size)}`);
    }
    return db;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
    throw error;
  }
}
