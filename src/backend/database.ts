import { createHash } from "node:crypto";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { PGlite, type Extension } from "@electric-sql/pglite";
import { PrismaPGlite } from "pglite-prisma-adapter";

const { pg_trgm }: { pg_trgm: Extension } = require("@electric-sql/pglite/contrib/pg_trgm");

type MigrationRecord = {
  name: string;
  checksum: string;
};

export async function openDatabase(dataDirectory: string, migrationsDirectory: string) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const database = new PGlite(join(dataDirectory, "postgres"), {
    extensions: { pg_trgm },
  });

  try {
    await applyMigrations(database, migrationsDirectory);
    return database;
  } catch (error) {
    await database.close();
    throw error;
  }
}

export function createPrismaAdapter(database: PGlite) {
  return new PrismaPGlite(database);
}

let instance: PGlite | undefined;

export async function startDopameDatabase(dataDirectory: string, migrationsDirectory: string) {
  if (!instance) instance = await openDatabase(dataDirectory, migrationsDirectory);
}

export function getDopamePrismaAdapter() {
  if (!instance) throw new Error("The Hoppscotch database has not started");
  return createPrismaAdapter(instance);
}

export async function closeDopameDatabase() {
  if (!instance) return;
  await instance.close();
  instance = undefined;
}

export async function applyMigrations(database: PGlite, directory: string) {
  const migrations = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  if (migrations.length === 0) {
    throw new Error(`No Hoppscotch migrations found in ${directory}`);
  }

  await database.exec(`
    CREATE TABLE IF NOT EXISTS "_dopame_migrations" (
      name text PRIMARY KEY,
      checksum text NOT NULL
    );
  `);

  const { rows } = await database.query<MigrationRecord>(
    'SELECT name, checksum FROM "_dopame_migrations"',
  );
  const known = new Map(rows.map(({ name, checksum }) => [name, checksum]));
  for (const name of known.keys()) {
    if (!migrations.includes(name)) {
      throw new Error(`Applied Hoppscotch migration ${name} is missing from this package`);
    }
  }

  for (const name of migrations) {
    const sql = await readFile(join(directory, name, "migration.sql"), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const previousChecksum = known.get(name);
    if (previousChecksum === checksum) continue;
    if (previousChecksum) {
      throw new Error(`Applied Hoppscotch migration ${name} has changed`);
    }

    try {
      await database.transaction(async (transaction) => {
        await transaction.exec(sql);
        await transaction.query(
          'INSERT INTO "_dopame_migrations" (name, checksum) VALUES ($1, $2)',
          [name, checksum],
        );
      });
    } catch (error) {
      throw new Error(`Failed to apply Hoppscotch migration ${name}`, { cause: error });
    }
  }
}
