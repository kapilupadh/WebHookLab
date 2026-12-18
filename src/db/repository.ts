import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Config } from "../config.ts";

type Endpoint = { id: string; createdAt: string };
type Capture = {
  endpointId: string;
  receivedAt: string;
  method: string;
  path: string;
  rawQuery: string | null;
  headers: string[];
  trailers: string[];
  contentType: string | null;
  body: Buffer;
};

type RequestSummary = Omit<Capture, "headers" | "trailers" | "body"> & {
  id: string;
  bodyBytes: number;
};

type RequestRow = RequestSummary & {
  headers: string;
  trailers: string;
  body: Uint8Array;
};

export function createRepository(db: DatabaseSync, config: Config) {
  const insertEndpoint = db.prepare(`
    INSERT INTO endpoints (id, created_at)
    SELECT ?, ? WHERE (SELECT count(*) FROM endpoints) < ?
  `);
  const listEndpoints = db.prepare(`
    SELECT id, created_at AS createdAt FROM endpoints
    ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?
  `);
  const getEndpoint = db.prepare(
    "SELECT id, created_at AS createdAt FROM endpoints WHERE id = ?",
  );
  const insertRequest = db.prepare(`
    INSERT INTO requests (id, endpoint_id, received_at, method, path, raw_query, headers, trailers, content_type, body)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const pruneRequests = db.prepare(`
    DELETE FROM requests WHERE endpoint_id = ? AND sequence <= (
      SELECT sequence FROM requests WHERE endpoint_id = ? ORDER BY sequence DESC LIMIT 1 OFFSET ?
    )
  `);
  const summaryColumns = `
    id, endpoint_id AS endpointId, received_at AS receivedAt, method, path,
    raw_query AS rawQuery, content_type AS contentType, length(body) AS bodyBytes
  `;
  const countEndpoints = db.prepare("SELECT count(*) AS total FROM endpoints");
  const recentRequests = db.prepare(`
    SELECT ${summaryColumns} FROM requests ORDER BY sequence DESC LIMIT 12
  `);
  const listRequests = db.prepare(`
    SELECT ${summaryColumns} FROM requests WHERE endpoint_id = ? ORDER BY sequence DESC LIMIT ? OFFSET ?
  `);
  const getRequest = db.prepare(`
    SELECT ${summaryColumns}, headers, trailers, body FROM requests WHERE endpoint_id = ? AND id = ?
  `);

  return {
    activity() {
      return {
        totalEndpoints: Number(countEndpoints.get()?.total),
        recentRequests: recentRequests.all() as RequestSummary[],
      };
    },
    createEndpoint() {
      const endpoint = {
        id: randomBytes(24).toString("hex"),
        createdAt: new Date().toISOString(),
      };
      return insertEndpoint.run(
        endpoint.id,
        endpoint.createdAt,
        config.maxEndpoints,
      ).changes
        ? endpoint
        : undefined;
    },
    listEndpoints(limit: number, offset: number) {
      return listEndpoints.all(limit, offset) as Endpoint[];
    },
    getEndpoint(id: string) {
      return getEndpoint.get(id) as Endpoint | undefined;
    },
    capture(request: Capture) {
      const id = randomBytes(24).toString("hex");
      db.exec("BEGIN IMMEDIATE");
      try {
        insertRequest.run(
          id,
          request.endpointId,
          request.receivedAt,
          request.method,
          request.path,
          request.rawQuery,
          JSON.stringify(request.headers),
          JSON.stringify(request.trailers),
          request.contentType,
          request.body,
        );
        pruneRequests.run(
          request.endpointId,
          request.endpointId,
          config.requestsPerEndpoint,
        );
        db.exec("COMMIT");
        return id;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    listRequests(id: string, limit: number, offset: number) {
      return listRequests.all(id, limit, offset) as RequestSummary[];
    },
    getRequest(id: string, requestId: string) {
      return getRequest.get(id, requestId) as RequestRow | undefined;
    },
  };
}

export type Repository = ReturnType<typeof createRepository>;
