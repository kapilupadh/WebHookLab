import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { HttpError } from "../http.ts";

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email().max(254));
export const newPassword = z
  .string()
  .min(15)
  .max(128)
  .refine(
    (value) => Buffer.byteLength(value) <= 256,
    "Password must fit within 256 UTF-8 bytes",
  );
export const suppliedPassword = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => Buffer.byteLength(value) <= 256);
const options = { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };
const dummySalt = randomBytes(16);
let active = 0;

async function derive(password: string, salt: Buffer) {
  if (active >= 2)
    throw new HttpError(
      429,
      "auth_busy",
      "Authentication is busy. Try again shortly.",
    );
  active += 1;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 64, options, (error, key) =>
        error ? reject(error) : resolve(key),
      );
    });
  } finally {
    active -= 1;
  }
}

export async function passwordHash(password: string) {
  const salt = randomBytes(16);
  return `scrypt-v1:${salt.toString("hex")}:${(await derive(password, salt)).toString("hex")}`;
}

export async function validPassword(password: string, stored?: string) {
  const parts = /^scrypt-v1:([a-f0-9]{32}):([a-f0-9]{128})$/.exec(stored ?? "");
  const salt = parts?.[1] ? Buffer.from(parts[1], "hex") : dummySalt;
  const expected = parts?.[2] ? Buffer.from(parts[2], "hex") : Buffer.alloc(64);
  const calculated = await derive(password, salt);
  return timingSafeEqual(calculated, expected) && parts !== null;
}
