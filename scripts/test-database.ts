import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrismaAdapter, openDatabase } from "../src/backend/database";

const upstream = process.argv[2];
assert(upstream, "Pass the pinned Hoppscotch source directory.");

const migrations = join(upstream, "packages/hoppscotch-backend/prisma/migrations");
const expectedCount = (await readdir(migrations, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory()).length;
const data = await mkdtemp(join(tmpdir(), "hoppscotch-migrations-"));

try {
  for (const attempt of [1, 2]) {
    const database = await openDatabase(data, migrations);
    try {
      const { rows } = await database.query<{ count: number; similarity: number }>(`
        SELECT (SELECT count(*)::int FROM "_dopame_migrations") AS count,
               similarity('hoppscotch', 'hoppscotch') AS similarity
      `);
      assert.deepEqual(rows, [{ count: expectedCount, similarity: 1 }]);
      if (attempt === 1) {
        const adapter = await createPrismaAdapter(database).connect();
        const result = await adapter.queryRaw({
          sql: 'SELECT COUNT(*)::int FROM "UserCollection"',
          args: [],
          argTypes: [],
        });
        assert.deepEqual(result.rows, [[0]]);
      }
    } finally {
      await database.close();
    }
  }
  console.log(`Applied ${expectedCount} Hoppscotch migrations and reopened the database successfully.`);
} finally {
  await rm(data, { recursive: true, force: true });
}
