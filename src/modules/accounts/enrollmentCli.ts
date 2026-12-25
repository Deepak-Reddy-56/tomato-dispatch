// Operator-only. Output is a one-time enrollment secret; never log/share publicly.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { pool } from "../../config/database.js";
import { emailSchema } from "./accountService.js";
import { issueEnrollment } from "./passkeyService.js";
try {
  const input = z.object({ email: emailSchema, mode: z.enum(["enroll","recover"]) }).strict().parse(JSON.parse(readFileSync(0,"utf8")));
  console.log(JSON.stringify(await issueEnrollment(input.email, input.mode === "recover")));
} catch {
  console.error("Enrollment issuance failed. Check account, mode and database. Existing passkeys require explicit recovery.");
  process.exitCode = 1;
} finally { await pool.end(); }
