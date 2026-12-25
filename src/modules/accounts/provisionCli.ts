// Operator-only invocation. Read JSON from stdin, never place passwords in argv,
// shell history or logs. No default credentials and no public admin signup.
import { readFileSync } from "node:fs";
import { pool } from "../../config/database.js";
import { provisionAccount, provisionSchema } from "./accountService.js";
try {
  const input = provisionSchema.parse(JSON.parse(readFileSync(0, "utf8")));
  const account = await provisionAccount(input);
  console.log(
    JSON.stringify({
      id: account.id,
      role: account.role,
      email: account.email,
    }),
  );
} catch {
  console.error(
    "Account provisioning failed. Check inputs, database connectivity and duplicate email.",
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}
