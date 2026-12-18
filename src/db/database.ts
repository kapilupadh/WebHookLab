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
    } else if (version !== 1) {
      throw new Error("Unsupported database schema version");
    }
    db.exec("COMMIT");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
