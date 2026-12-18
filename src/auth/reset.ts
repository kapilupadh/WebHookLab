import { json, Router } from "express";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { parseInput } from "../debug/contracts.ts";
import { HttpError } from "../http.ts";
import { createLimiter, ipLimit } from "../security/limits.ts";
import { emailSchema, newPassword, passwordHash } from "./password.ts";
import { newToken, tokenHash } from "./store.ts";
import type { AuthStore } from "./store.ts";

export type ResetDelivery = (message: {
  email: string;
  token: string;
  expiresAt: number;
}) => Promise<void>;

export function resetRoutes(
  db: DatabaseSync,
  accounts: AuthStore,
  deliver: ResetDelivery,
) {
  const router = Router();
  const limit = createLimiter(3, 30 * 60_000);
  const perIp = ipLimit(6, 30 * 60_000);
  const parser = json({ limit: "4kb", inflate: false });
  const insert = db.prepare("INSERT INTO password_resets VALUES (?,?,?)");
  const find = db.prepare(
    "SELECT user_id FROM password_resets WHERE token_hash=? AND expires_at>?",
  );
  const removeForUser = db.prepare(
    "DELETE FROM password_resets WHERE user_id=?",
  );
  const update = db.prepare("UPDATE users SET password_hash=? WHERE id=?");
  const removeSessions = db.prepare("DELETE FROM sessions WHERE user_id=?");
  const removeToken = db.prepare(
    "DELETE FROM password_resets WHERE token_hash=?",
  );

  router.post("/reset/request", perIp, parser, (req, res) => {
    const { email } = parseInput(
      z.strictObject({ email: emailSchema }),
      req.body,
    );
    limit(email);
    const account = accounts.byEmail(email);
    if (account) {
      const token = newToken();
      const key = tokenHash(token);
      const expiresAt = Date.now() + 20 * 60_000;
      removeForUser.run(account.id);
      insert.run(key, account.id, expiresAt);
      void Promise.resolve()
        .then(() => deliver({ email, token, expiresAt }))
        .catch(() => {
          try {
            removeToken.run(key);
          } catch {
            /* Server may be shutting down. */
          }
        });
    }
    res.status(202).json({ ok: true });
  });
  router.post("/reset/complete", perIp, parser, async (req, res) => {
    const { token, password } = parseInput(
      z.strictObject({
        token: z.string().regex(/^[a-f0-9]{64}$/),
        password: newPassword,
      }),
      req.body,
    );
    const key = tokenHash(token);
    const invalid = () =>
      new HttpError(
        400,
        "invalid_reset",
        "The reset link is invalid or expired",
      );
    if (!find.get(key, Date.now())) throw invalid();
    const hash = await passwordHash(password);
    db.exec("BEGIN IMMEDIATE");
    try {
      const row = find.get(key, Date.now());
      if (typeof row?.user_id !== "string") throw invalid();
      update.run(hash, row.user_id);
      removeForUser.run(row.user_id);
      removeSessions.run(row.user_id);
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
    res.json({ ok: true });
  });
  return router;
}
