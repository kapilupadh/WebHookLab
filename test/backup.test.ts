import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openDatabase } from "../src/db/database.ts";
import { createBackup, verifyBackup } from "../src/db/backup.ts";
import { createRepository } from "../src/db/repository.ts";
import { readConfig } from "../src/config.ts";

it("backups a live WAL database, restores binary data, and refuses to overwrite an existing destination", async () => {
  const directory = mkdtempSync(".test-");
  const live = join(directory, "live.sqlite");
  const snapshot = join(directory, "backup.sqlite");
  const restored = join(directory, "restored.sqlite");
  const db = openDatabase(live);
  try {
    const config = readConfig({});
    const repo = createRepository(db, config);
    const endpoint = repo.createEndpoint();
    if (!endpoint) throw new Error("Missing endpoint");
    const payload = Buffer.from([0, 255, 128, 1]);
    const capture = {
      endpointId: endpoint.id,
      receivedAt: endpoint.createdAt,
      method: "POST",
      path: "/fixture",
      rawQuery: null,
      headers: [],
      trailers: [],
      contentType: "application/octet-stream",
      body: payload,
    };
    const id = repo.capture(capture);
    expect(statSync(live + "-wal").size).toBeGreaterThan(0);
    expect(await createBackup(live, snapshot)).toEqual({
      schemaVersion: 3,
      endpoints: 1,
      requests: 1,
    });
    expect(statSync(snapshot).mode & 0o777).toBe(0o600);
    repo.capture(capture);
    await expect(createBackup(live, snapshot)).rejects.toThrow(
      "already exists",
    );
    await expect(createBackup(live, live)).rejects.toThrow("already exists");
    expect(await createBackup(snapshot, restored)).toEqual(
      verifyBackup(snapshot),
    );
    const copy = openDatabase(restored);
    try {
      const restoredRepo = createRepository(copy, config);
      expect(restoredRepo.listRequests(endpoint.id, 10, 0)).toHaveLength(1);
      expect(restoredRepo.getRequest(endpoint.id, id)?.body).toEqual(
        new Uint8Array(payload),
      );
    } finally {
      copy.close();
    }
    expect(repo.listRequests(endpoint.id, 10, 0)).toHaveLength(2);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
