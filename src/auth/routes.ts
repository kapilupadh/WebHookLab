import { json, Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Config } from "../config.ts";
import { parseInput } from "../debug/contracts.ts";
import { HttpError } from "../http.ts";
import { createLimiter, ipLimit } from "../security/limits.ts";
import {
  emailSchema,
  newPassword,
  passwordHash,
  suppliedPassword,
  validPassword,
} from "./password.ts";
import { csrfToken } from "./store.ts";
import type { AuthStore, Session } from "./store.ts";

const unsafe = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const signup = z.strictObject({ email: emailSchema, password: newPassword });
const login = z.strictObject({
  email: emailSchema,
  password: suppliedPassword,
});
const change = z.strictObject({
  currentPassword: suppliedPassword,
  password: newPassword,
});

function cookieName(config: Config) {
  return config.production ? "__Host-webhooklab" : "webhooklab_session";
}

export function readSessionCookie(req: Request, config: Config) {
  const name = cookieName(config);
  const matches = (req.get("cookie") ?? "")
    .split(";")
    .map((value) => value.trim())
    .filter((value) => value.startsWith(name + "="));
  const token =
    matches.length === 1 ? matches[0]?.slice(name.length + 1) : undefined;
  return token && /^[a-f0-9]{64}$/.test(token) ? token : undefined;
}

export function requestSession(res: Response): Session {
  return res.locals.session as Session;
}

export function trustedOrigin(config: Config): RequestHandler {
  return (req, _res, next) => {
    const origin = req.get("origin");
    if (
      unsafe.has(req.method) &&
      (!origin ||
        (origin !== config.apiBaseUrl && origin !== config.dashboardOrigin))
    ) {
      throw new HttpError(
        403,
        "origin_not_allowed",
        "A trusted Origin is required",
      );
    }
    next();
  };
}

export function requireSession(
  store: AuthStore,
  config: Config,
): RequestHandler {
  return (req, res, next) => {
    const raw = readSessionCookie(req, config);
    const session = raw && store.session(raw);
    if (!session)
      throw new HttpError(
        401,
        "authentication_required",
        "Sign in to continue",
      );
    const supplied = req.get("x-csrf-token");
    if (unsafe.has(req.method) || supplied !== undefined) {
      if (
        !supplied ||
        !/^[a-f0-9]{64}$/.test(supplied) ||
        !timingSafeEqual(Buffer.from(session.csrf), Buffer.from(supplied))
      ) {
        if (!unsafe.has(req.method))
          throw new HttpError(
            401,
            "authentication_required",
            "Session changed. Refresh before continuing.",
          );
        throw new HttpError(
          403,
          "invalid_csrf",
          "Refresh the session before trying again",
        );
      }
    }
    res.locals.session = session;
    next();
  };
}

export function authRoutes(
  store: AuthStore,
  config: Config,
  revokeStream: (key: string) => void,
) {
  const router = Router();
  const authLimit = ipLimit(12, 15 * 60_000);
  const accountLimit = createLimiter(8, 15 * 60_000);
  const parser = json({ limit: "4kb", inflate: false });
  const signedIn = requireSession(store, config);
  const cookie = {
    path: "/",
    httpOnly: true,
    secure: config.production,
    sameSite: "lax" as const,
  };
  function establish(
    req: Request,
    res: Response,
    account: { id: string; email: string; createdAt: string },
    status: number,
  ) {
    const old = readSessionCookie(req, config);
    if (old) {
      const previous = store.session(old);
      if (previous) revokeStream(previous.key);
    }
    const { token, expiresAt } = store.open(account.id, old);
    res.cookie(cookieName(config), token, {
      ...cookie,
      expires: new Date(expiresAt),
    });
    res.status(status).json({
      user: {
        id: account.id,
        email: account.email,
        createdAt: account.createdAt,
      },
      csrfToken: csrfToken(token),
      expiresAt,
    });
  }
  router.get("/me", signedIn, (_req, res) => {
    const { userId, email, createdAt, csrf, expiresAt } = requestSession(res);
    res.json({
      user: { id: userId, email, createdAt },
      csrfToken: csrf,
      expiresAt,
    });
  });
  router.post("/register", authLimit, parser, async (req, res) => {
    if (!config.registration)
      throw new HttpError(
        403,
        "registration_disabled",
        "Registration is disabled",
      );
    const { email, password } = parseInput(signup, req.body);
    accountLimit("register:" + email);
    const account = store.create(email, await passwordHash(password));
    if (!account)
      throw new HttpError(
        409,
        "registration_unavailable",
        "Could not register this account",
      );
    establish(req, res, account, 201);
  });
  router.post("/login", authLimit, parser, async (req, res) => {
    const { email, password } = parseInput(login, req.body);
    accountLimit("login:" + email);
    const account = store.byEmail(email);
    if (
      !(await validPassword(password, account?.passwordHash)) ||
      !account ||
      store.byEmail(email)?.passwordHash !== account.passwordHash
    ) {
      throw new HttpError(
        401,
        "invalid_credentials",
        "Email or password is incorrect",
      );
    }
    establish(req, res, account, 200);
  });
  router.post("/logout", signedIn, (_req, res) => {
    const { key } = requestSession(res);
    store.revoke(key);
    revokeStream(key);
    res.clearCookie(cookieName(config), cookie).json({ ok: true });
  });
  router.post("/password", signedIn, authLimit, parser, async (req, res) => {
    const { currentPassword, password } = parseInput(change, req.body);
    const session = requestSession(res);
    accountLimit("change:" + session.userId);
    const account = store.byEmail(session.email);
    if (
      !account ||
      !(await validPassword(currentPassword, account.passwordHash))
    ) {
      throw new HttpError(
        401,
        "invalid_credentials",
        "Current password is incorrect",
      );
    }
    if (
      !store.changePassword(
        account.id,
        account.passwordHash,
        await passwordHash(password),
      )
    ) {
      throw new HttpError(
        409,
        "password_changed",
        "Password changed elsewhere. Sign in again.",
      );
    }
    revokeStream(session.key);
    establish(req, res, account, 200);
  });
  return router;
}
