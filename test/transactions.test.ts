import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readConfig } from "../src/config.ts";
import { openDatabase } from "../src/db/database.ts";
import { createRepository } from "../src/db/repository.ts";

describe("SQLite failure handling", () => {
  it.each(["ABORT", "ROLLBACK"] as const)(
    "preserves the original SQLite error after a trigger issues %s",
    (action) => {
      const db = openDatabase(":memory:");
      try {
        const repo = createRepository(db, readConfig({}));
        const endpoint = repo.createEndpoint();
        if (!endpoint) throw new Error("Missing fixture endpoint");
        const capture = {
          endpointId: endpoint.id,
          receivedAt: endpoint.createdAt,
          method: "POST",
          path: "/fixture",
          rawQuery: null,
          headers: [],
          trailers: [],
          contentType: null,
          body: Buffer.from([0, 255, 42]),
        };
        const original = repo.capture(capture);
        const recordReplay = () =>
          repo.addReplay(
            endpoint.id,
            original,
            "https://allowed.example.com",
            "POST",
            endpoint.createdAt,
            { status: 200, elapsedMs: 1, responseBytes: 0, error: null },
          );
        recordReplay();

        db.exec(`
          CREATE TRIGGER fail_capture AFTER INSERT ON requests
          BEGIN SELECT RAISE(${action}, 'capture fixture failure'); END;
          CREATE TRIGGER fail_replay AFTER INSERT ON replay_attempts
          BEGIN SELECT RAISE(${action}, 'replay fixture failure'); END;
        `);

        expect(() => repo.capture(capture)).toThrow("capture fixture failure");
        expect(db.isTransaction).toBe(false);
        expect(() => recordReplay()).toThrow("replay fixture failure");
        expect(db.isTransaction).toBe(false);
        expect(
          repo.listRequests(endpoint.id, 10, 0).map((request) => request.id),
        ).toEqual([original]);
        expect(repo.getRequest(endpoint.id, original)?.body).toEqual(
          new Uint8Array(capture.body),
        );
        expect(repo.listReplays(endpoint.id, original)).toHaveLength(1);
      } finally {
        db.close();
      }
    },
  );

  it("rejects a future schema version without changing persisted data or its version", async () => {
    const directory = mkdtempSync(".test-");
    const path = join(directory, "future.sqlite");
    try {
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(path);
      db.exec(
        "CREATE TABLE future_data (bytes BLOB); INSERT INTO future_data VALUES (X'00FF'); PRAGMA user_version=99",
      );
      db.close();

      expect(() => openDatabase(path)).toThrow(
        "Unsupported database schema version",
      );

      const reopened = new DatabaseSync(path);
      try {
        expect(
          reopened.prepare("PRAGMA user_version").get()?.user_version,
        ).toBe(99);
        expect(
          reopened.prepare("SELECT hex(bytes) AS bytes FROM future_data").get()
            ?.bytes,
        ).toBe("00FF");
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
