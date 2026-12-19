import { createBackup, verifyBackup } from "./backup.ts";
import { readConfig } from "../config.ts";
import { emailSchema } from "../auth/password.ts";
import { openDatabase } from "./database.ts";

async function main() {
  const [command, email, id, extra] = process.argv.slice(2);
  if (command === "backup" || command === "verify" || command === "restore") {
    if (
      !email ||
      (command === "restore" ? !id || extra !== undefined : id !== undefined)
    ) {
      throw new Error(
        "Usage: backup FILE, verify FILE, or restore BACKUP NEW_DATABASE",
      );
    }
    if (command === "verify") {
      console.info(JSON.stringify(verifyBackup(email)));
    } else if (command === "backup") {
      console.info(
        JSON.stringify(await createBackup(readConfig().databasePath, email)),
      );
    } else {
      verifyBackup(email);
      console.info(JSON.stringify(await createBackup(email, id ?? "")));
    }
    return;
  }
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
  await main();
} catch (error) {
  console.error(
    error instanceof Error && !("code" in error)
      ? error.message
      : "Database administration failed.",
  );
  process.exitCode = 1;
}
