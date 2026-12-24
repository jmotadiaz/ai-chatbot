import fs from "node:fs";
import path from "node:path";
import { afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { drizzle } from "drizzle-orm/pglite";
import { schema, setDb, type DB } from "@/lib/infrastructure/db/db";

const activeClients: PGlite[] = [];

export async function closeTestDbs(): Promise<void> {
  const clients = activeClients.splice(0);
  await Promise.all(
    clients.map(async (client) => {
      if (!client.closed) {
        await client.close();
      }
    }),
  );
}

afterAll(closeTestDbs);

/**
 * Applies the SQL migrations in filename order, limited to the optional
 * inclusive `from`/`until` bounds. Bounds exist so the migration regression
 * tests can replay an older slice of the history and then the newer one.
 */
export async function applySqlMigrations(
  pglite: PGlite,
  { from, until }: { from?: string; until?: string } = {},
) {
  const migrationsFolder = path.resolve(process.cwd(), "./lib/infrastructure/db/migrations");
  const files = fs.readdirSync(migrationsFolder)
    .filter((file) => file.endsWith(".sql"))
    .sort();

  for (const file of files) {
    if (from && file < from) continue;
    if (until && file > until) continue;

    const filePath = path.join(migrationsFolder, file);
    const sqlContent = fs.readFileSync(filePath, "utf8");
    try {
      await pglite.exec(sqlContent);
    } catch (err) {
      console.error(`❌ Migration failed at: ${file}`, err);
      throw err;
    }
  }
}

export async function setupTestDb(): Promise<DB> {
  // 1. Spin up PGlite with pgvector support
  const pglite = await PGlite.create({
    extensions: {
      vector,
    },
  });
  activeClients.push(pglite);

  // 2. Run migrations
  await applySqlMigrations(pglite);

  // 3. Setup Drizzle client and set it globally
  const db = drizzle({ client: pglite, schema });
  setDb(db as DB);

  return db;
}
