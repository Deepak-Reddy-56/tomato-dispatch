import { Pool, type PoolClient } from "pg";
import { env } from "./env.js";

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  connectionTimeoutMillis: 3000,
});

// An unexpected disconnect of an idle client emits an error on the pool.
// Keep the API alive so the pool can reconnect after PostgreSQL recovers.
pool.on("error", error => {
  console.error("PostgreSQL idle client disconnected", { name: error.name });
});

export async function withTransaction<T>(
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let transactionStarted = false;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    const result = await operation(client);
    await client.query("COMMIT");
    transactionStarted = false;
    return result;
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          "Transaction failed and could not be rolled back",
        );
      }
    }
    throw error;
  } finally {
    client.release();
  }
}