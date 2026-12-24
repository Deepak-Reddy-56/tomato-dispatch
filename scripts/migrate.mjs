import "dotenv/config";
import { readFile, readdir } from "node:fs/promises";
import pg from "pg";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
const directory = new URL("../database/migrations/", import.meta.url);
await client.connect();
try {
  await client.query("SELECT pg_advisory_lock(7243821)");
  const files = (await readdir(directory)).filter(name => name.endsWith(".sql")).sort();
  const baseline = process.argv.find(arg => arg.startsWith("--baseline-through="))?.split("=")[1];
  if (baseline && !files.includes(baseline)) throw new Error("Baseline must be an exact migration filename");
  const { rows: [existing] } = await client.query(
    "SELECT to_regclass('public.schema_migrations') AS ledger, to_regclass('public.orders') AS orders",
  );
  if (!existing.ledger && existing.orders && !baseline) {
    throw new Error("Existing unmanaged database: back up and verify applied migrations; explicitly baseline the ledger (see README).");
  }
  if (baseline && (!existing.orders || existing.ledger)) throw new Error("Baseline is only for an existing unmanaged database");
  await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  if (baseline) {
    await client.query("INSERT INTO schema_migrations (name) SELECT unnest($1::text[])", [files.slice(0, files.indexOf(baseline) + 1)]);
    console.log("Recorded previously applied migrations through", baseline);
  }
  const { rows } = await client.query("SELECT name FROM schema_migrations");
  const applied = new Set(rows.map(row => row.name));
  for (const name of files) {
    if (applied.has(name)) continue;
    await client.query("BEGIN");
    try {
      await client.query(await readFile(new URL(name, directory), "utf8"));
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
      await client.query("COMMIT");
      console.log("Applied", name);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
} finally {
  await client.end();
}
