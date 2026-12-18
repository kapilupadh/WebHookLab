import { readConfig } from "../config.ts";
import { emailSchema } from "../auth/password.ts";
import { openDatabase } from "./database.ts";

function main() {
  const [command, email, id, extra] = process.argv.slice(2);
  if (
    (command !== "migrate" && command !== "claim") ||
    (command === "migrate" && email !== undefined) ||
    (command === "claim" &&
      (!email || !/^[a-f0-9]{48}$/.test(id ?? "") || extra !== undefined))
  ) {
    throw new Error(
      "Usage: npm run db:migrate or npm run db:claim -- EMAIL ENDPOINT_ID",
    );
  }
  const config = readConfig();
  const db = openDatabase(config.databasePath, config.databaseStorageBytes);
  try {
    if (command === "migrate") {
      console.info("Schema version 3 is ready.");
      return;
    }
    const normalized = emailSchema.parse(email);
    const result = db
      .prepare(
        `
      UPDATE endpoints SET owner_id=(SELECT id FROM users WHERE email=?)
      WHERE id=? AND owner_id IS NULL AND EXISTS (SELECT 1 FROM users WHERE email=?)
    `,
      )
      .run(normalized, id ?? "", normalized);
    if (!result.changes)
      throw new Error(
        "No endpoint claimed. Check the account and confirm the endpoint is unclaimed.",
      );
    console.info(
      "Claimed one legacy endpoint. Its receiver URL and history were preserved.",
    );
  } finally {
    db.close();
  }
}
try {
  main();
} catch (error) {
  console.error(
    error instanceof Error && !("code" in error)
      ? error.message
      : "Database administration failed.",
  );
  process.exitCode = 1;
}
