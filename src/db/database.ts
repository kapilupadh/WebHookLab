import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createRequire } from "node:module";

// Resolve the Node-only builtin directly when a test runner transforms ESM.
const { DatabaseSync } = createRequire(import.meta.url)(
  "node:sqlite",
) as typeof import("node:sqlite");

export function openDatabase(path: string) {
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
    } else if (version !== 1 && version !== 2) {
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
    db.exec("COMMIT");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
