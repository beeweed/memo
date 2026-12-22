import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const root = await mkdtemp(join(tmpdir(), "mythopus-storage-"));
process.env.MYTHOPUS_ROOT = root;

const { ensureDatadir, datadir } = await import("../datadir/index.ts");
const { db } = await import("../db/index.ts");
const { ensureProfilesStore } = await import("../profiles/index.ts");
const { createZip, readZip, crc32 } = await import("./zip.ts");
const { createBackup, clearStorage, stageRestore, storageOverview, wipeData } = await import("./index.ts");
const { mkdir, readFile, writeFile, stat } = await import("node:fs/promises");

ensureDatadir();
await db.init();
await ensureProfilesStore();

test.after(async () => {
  await db.close();
  await rm(root, { recursive: true, force: true });
});

test("zip round-trips text, binary and empty entries", () => {
  const entries = [
    { path: "a/hello.txt", data: Buffer.from("hello world\n".repeat(50)) },
    { path: "b/binary.bin", data: Buffer.from([0, 1, 2, 3, 250, 251, 252]) },
    { path: "empty.txt", data: Buffer.alloc(0) },
    { path: "üñïçødé.txt", data: Buffer.from("unicode name") },
  ];
  const archive = createZip(entries);
  const read = readZip(archive);
  assert.equal(read.length, entries.length);
  for (const entry of entries) {
    const found = read.find((item) => item.path === entry.path);
    assert.ok(found, `missing ${entry.path}`);
    assert.deepEqual(found.data, entry.data);
  }
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
});

test("zip reader rejects a file that is not an archive", () => {
  assert.throws(() => readZip(Buffer.from("definitely not a zip")), /valid ZIP/);
});

test("storage overview reports the database and the active profile", async () => {
  await mkdir(datadir.cache, { recursive: true });
  await writeFile(join(datadir.cache, "sample.json"), "{}", "utf8");
  const overview = await storageOverview();
  assert.equal(overview.profileId, "default");
  const database = overview.categories.find((category) => category.id === "database");
  assert.ok(database && database.bytes > 0);
  const cache = overview.categories.find((category) => category.id === "cache");
  assert.ok(cache && cache.clearable && cache.bytes > 0);
  assert.equal(overview.profiles.length, 1);
  assert.equal(overview.profiles[0].id, "default");
  assert.ok(overview.totalBytes > 0);
});

test("clearStorage removes a disposable category and frees bytes", async () => {
  await mkdir(datadir.cache, { recursive: true });
  await writeFile(join(datadir.cache, "throwaway.bin"), Buffer.alloc(4096, 7));
  const before = await storageOverview();
  const result = await clearStorage("cache");
  assert.ok(result.freedBytes > 0);
  assert.equal(await stat(join(datadir.cache, "throwaway.bin")).catch(() => null), null);
  assert.ok(result.overview.totalBytes < before.totalBytes);
  await assert.rejects(() => clearStorage("database"), /Unknown storage category/);
});

test("backup contains the database and restore accepts it", async () => {
  const backup = await createBackup();
  assert.ok(backup.bytes > 0);
  assert.match(backup.filename, /^mythopus-backup-.*\.zip$/);
  const entries = readZip(backup.buffer);
  assert.ok(entries.some((entry) => entry.path === "backup-manifest.json"));
  assert.ok(entries.some((entry) => entry.path.startsWith("db/") && entry.path.endsWith(".sqlite")));
  assert.ok(!entries.some((entry) => entry.path.startsWith("logs/")));

  const plan = await stageRestore(backup.buffer);
  assert.ok(plan.entries > 0);
  const restoredDb = await readFile(join(plan.stagingDir, "db", "mythopus.sqlite"));
  assert.ok(restoredDb.length > 0);
  await rm(plan.stagingDir, { recursive: true, force: true });
});

test("backup skips disposable folders inside profile trees too", async () => {
  const profileDir = join(datadir.basePath, "profiles", "second");
  await mkdir(join(profileDir, "logs"), { recursive: true });
  await mkdir(join(profileDir, "voice", "audio"), { recursive: true });
  await mkdir(join(profileDir, "memory"), { recursive: true });
  await writeFile(join(profileDir, "logs", "server.log"), "log line", "utf8");
  await writeFile(join(profileDir, "voice", "audio", "speech_1.wav"), Buffer.alloc(2048, 1));
  await writeFile(join(profileDir, "memory", "MEMORY.md"), "# Memory", "utf8");
  await writeFile(join(datadir.basePath, "backup-manifest.json"), "{}", "utf8");

  const entries = readZip((await createBackup()).buffer);
  const paths = entries.map((entry) => entry.path);
  assert.ok(paths.includes("profiles/second/memory/MEMORY.md"));
  assert.ok(!paths.some((path) => path.endsWith("/logs/server.log")));
  assert.ok(!paths.some((path) => path.includes("voice/audio/")));
  assert.equal(paths.filter((path) => path.endsWith("backup-manifest.json")).length, 1);

  await rm(join(datadir.basePath, "profiles"), { recursive: true, force: true });
  await rm(join(datadir.basePath, "backup-manifest.json"), { force: true });
});

test("stageRestore refuses a zip that is not a Mythopus backup", async () => {
  const archive = createZip([{ path: "notes.txt", data: Buffer.from("hello") }]);
  await assert.rejects(() => stageRestore(archive), /does not look like a Mythopus backup/);
});

test("wipeData deletes the profile data but keeps the daemon folder", async () => {
  await mkdir(join(datadir.basePath, "daemon"), { recursive: true });
  await writeFile(join(datadir.basePath, "daemon", "status.json"), "{}", "utf8");
  await wipeData();
  assert.ok(await stat(join(datadir.basePath, "daemon", "status.json")));
  assert.equal(await stat(join(datadir.basePath, "memory")).catch(() => null), null);
});
