import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const root = await mkdtemp(join(tmpdir(), "mythopus-datadir-"));
process.env.MYTHOPUS_ROOT = root;
delete process.env.MYTHOPUS_PROFILE;

// A datadir written by an earlier release: its folder and database names are not hard-coded.
const previous = join(root, ".previous-release");
mkdirSync(join(previous, "db"), { recursive: true });
mkdirSync(join(previous, "memory"), { recursive: true });
mkdirSync(join(previous, "skills"), { recursive: true });
writeFileSync(join(previous, "db", "old.sqlite"), "database");
writeFileSync(join(previous, "memory", "memory.json"), "{}");
writeFileSync(join(previous, "skills", "skills.json"), "{}");
writeFileSync(join(previous, "memory", "MEMORY.md"), "kept");

const { datadir, ensureDatadir } = await import("./index.ts");
ensureDatadir();

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("adopts the datadir of an earlier release", () => {
  assert.equal(datadir.path, join(root, ".mythopus"));
  assert.equal(existsSync(previous), false);
});

test("renames the previous database file", () => {
  assert.equal(datadir.databaseFile, join(root, ".mythopus", "db", "mythopus.sqlite"));
  assert.equal(existsSync(datadir.databaseFile), true);
  assert.equal(existsSync(join(root, ".mythopus", "db", "old.sqlite")), false);
});

test("keeps the files of the adopted datadir", async () => {
  assert.equal(await readFile(join(root, ".mythopus", "memory", "MEMORY.md"), "utf8"), "kept");
});
