import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Config } from "../config.ts";

export const tokenHash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const csrfToken = (value: string) =>
  tokenHash(`webhooklab-csrf:${value}`);
export const newToken = () => randomBytes(32).toString("hex");
export type Account = {
  id: string;
  email: string;
  createdAt: string;
  passwordHash: string;
};
export type Session = {
  key: string;
  userId: string;
  email: string;
  createdAt: string;
  expiresAt: number;
  csrf: string;
};

export function authStore(db: DatabaseSync, config: Config) {
  const byEmail = db.prepare(
    "SELECT id,email,created_at AS createdAt,password_hash AS passwordHash FROM users WHERE email=?",
  );
  const addUser = db.prepare(`INSERT INTO users SELECT ?,?,?,?
    WHERE (SELECT count(*) FROM users) < ? ON CONFLICT(email) DO NOTHING`);
  const session =
    db.prepare(`SELECT u.id AS userId,u.email,u.created_at AS createdAt,s.expires_at AS expiresAt
    FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`);
  const addSession = db.prepare("INSERT INTO sessions VALUES (?,?,?,?)");
  const revoke = db.prepare("DELETE FROM sessions WHERE token_hash=?");
  const prune =
    db.prepare(`DELETE FROM sessions WHERE user_id=? AND token_hash IN (
    SELECT token_hash FROM sessions WHERE user_id=? ORDER BY created_at DESC,rowid DESC LIMIT -1 OFFSET 10
  )`);
  const expire = db.prepare("DELETE FROM sessions WHERE expires_at<=?");
  const expireReset = db.prepare(
    "DELETE FROM password_resets WHERE expires_at<=?",
  );
  const change = db.prepare(
    "UPDATE users SET password_hash=? WHERE id=? AND password_hash=?",
  );
  const revokeAll = db.prepare("DELETE FROM sessions WHERE user_id=?");
  return {
    byEmail(email: string) {
      return byEmail.get(email) as Account | undefined;
    },
    create(email: string, hash: string) {
      const account = {
        id: newToken(),
        email,
        createdAt: new Date().toISOString(),
      };
      return addUser.run(
        account.id,
        email,
        hash,
        account.createdAt,
        config.maxUsers,
      ).changes
        ? account
        : undefined;
    },
    session(raw: string): Session | undefined {
      const key = tokenHash(raw);
      const row = session.get(key, Date.now()) as
        Omit<Session, "key" | "csrf"> | undefined;
      return row && { ...row, key, csrf: csrfToken(raw) };
    },
    open(userId: string, previous?: string) {
      const token = newToken();
      const now = Date.now();
      const expiresAt = now + config.sessionHours * 3_600_000;
      db.exec("BEGIN IMMEDIATE");
      try {
        if (previous) revoke.run(tokenHash(previous));
        addSession.run(tokenHash(token), userId, expiresAt, now);
        prune.run(userId, userId);
        db.exec("COMMIT");
        return { token, expiresAt };
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    },
    active(key: string) {
      return Boolean(session.get(key, Date.now()));
    },
    revoke(key: string) {
      revoke.run(key);
    },
    cleanup() {
      const now = Date.now();
      expire.run(now);
      expireReset.run(now);
    },
    changePassword(userId: string, previousHash: string, nextHash: string) {
      db.exec("BEGIN IMMEDIATE");
      try {
        const changed = change.run(nextHash, userId, previousHash).changes;
        if (changed) {
          revokeAll.run(userId);
          db.prepare("DELETE FROM password_resets WHERE user_id=?").run(userId);
        }
        db.exec("COMMIT");
        return Boolean(changed);
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
export type AuthStore = ReturnType<typeof authStore>;
