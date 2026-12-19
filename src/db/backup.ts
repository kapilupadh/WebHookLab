import {
  chmodSync,
  existsSync,
  linkSync,
  mkdtempSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createRequire } from "node:module";

const { DatabaseSync, backup } = createRequire(import.meta.url)(
  "node:sqlite",
) as typeof import("node:sqlite");

export function verifyBackup(path: string) {
  if (!statSync(path).isFile())
    throw new Error("Backup must be a regular SQLite file");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const schemaVersion = Number(
      db.prepare("PRAGMA user_version").get()?.user_version,
    );
    if (
      ![1, 2, 3].includes(schemaVersion) ||
      db.prepare("PRAGMA integrity_check(1)").get()?.integrity_check !== "ok" ||
      db.prepare("PRAGMA foreign_key_check").get()
    ) {
      throw new Error("Backup failed schema or integrity checks");
    }
    const endpoints = Number(
      db.prepare("SELECT count(*) AS count FROM endpoints").get()?.count,
    );
    const requests = Number(
      db.prepare("SELECT count(*) AS count FROM requests").get()?.count,
    );
    return { schemaVersion, endpoints, requests };
  } finally {
    db.close();
  }
}

export async function createBackup(source: string, destination: string) {
  if (source === ":memory:" || !statSync(source).isFile())
    throw new Error("Backup requires an existing SQLite file");
  const target = resolve(destination);
  if (existsSync(target)) throw new Error("Destination already exists");
  const scratch = mkdtempSync(join(dirname(target), ".webhooklab-backup-"));
  const temporary = join(scratch, "snapshot.sqlite");
  try {
    const db = new DatabaseSync(source, { readOnly: true });
    try {
      await backup(db, temporary, { rate: 128 });
    } finally {
      db.close();
    }
    chmodSync(temporary, 0o600);
    const result = verifyBackup(temporary);
    // Create the final name atomically and fail even if a competing path appeared.
    linkSync(temporary, target);
    return result;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
