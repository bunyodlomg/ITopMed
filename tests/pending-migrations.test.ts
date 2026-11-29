import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { pendingMigrations } from "../scripts/lib/migrate";

/**
 * The packaged app takes a backup before an update only when the new version brings database
 * changes; a migrated database with the same migrations has nothing pending.
 */
const real = path.join(process.cwd(), "prisma", "migrations");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "itopmed-pending-"));

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("pendingMigrations", () => {
  it("is 0 for the test database with the repository's migrations", async () => {
    expect(await pendingMigrations(process.env.MIGRATION_DATABASE_URL!, real)).toBe(0);
  });

  it("counts a migration the database has not applied yet", async () => {
    for (const n of fs.readdirSync(real)) if (fs.existsSync(path.join(real, n, "migration.sql"))) fs.cpSync(path.join(real, n), path.join(tmp, n), { recursive: true });
    fs.mkdirSync(path.join(tmp, "99999999999999_future"));
    fs.writeFileSync(path.join(tmp, "99999999999999_future", "migration.sql"), "SELECT 1;");
    expect(await pendingMigrations(process.env.MIGRATION_DATABASE_URL!, tmp)).toBe(1);
  });
});
