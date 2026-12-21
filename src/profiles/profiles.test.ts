import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

const root = await mkdtemp(join(tmpdir(), "mythopus-profiles-"));
process.env.MYTHOPUS_ROOT = root;
delete process.env.MYTHOPUS_PROFILE;

const profiles = await import("./index.ts");
const { datadir } = await import("../datadir/index.ts");

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=";

after(async () => {
  await rm(root, { recursive: true, force: true });
});

test("the default profile is created and active", async () => {
  const list = await profiles.ensureProfilesStore();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, "default");
  assert.equal(list[0].active, true);
  assert.equal(list[0].builtin, true);
  assert.equal(list[0].logo, null);
  assert.equal(profiles.readActiveMarker(), "default");
  assert.equal(profiles.activeProfileId(), "default");
});

test("a profile requires a logo and a name", async () => {
  await assert.rejects(() => profiles.createProfile({ name: "Work" }), /logo is required/i);
  await assert.rejects(
    () => profiles.createProfile({ name: "", logo: PNG }),
    /name is required/i,
  );
});

test("a new profile gets its own empty datadir and logo", async () => {
  const created = await profiles.createProfile({
    name: "Work",
    description: "Client work",
    logo: PNG,
  });
  assert.match(created.id, /^[a-z0-9]{16}$/);
  assert.equal(created.name, "Work");
  assert.equal(created.description, "Client work");
  assert.equal(created.active, false);
  assert.match(created.logoUrl ?? "", new RegExp(`^/api/profiles/${created.id}/logo\\?v=`));

  const directory = join(datadir.profiles, created.id);
  assert.equal(existsSync(directory), true);
  assert.equal(existsSync(join(directory, "db")), false);

  const logo = await profiles.profileLogoPath(created.id);
  assert.ok(logo);
  assert.deepEqual(await readFile(logo), Buffer.from(PNG.split(",")[1], "base64"));

  const list = await profiles.listProfiles();
  assert.equal(list.filter((profile) => profile.id === created.id).length, 1);
});

test("the active marker is written separately from the running profile", async () => {
  const created = (await profiles.listProfiles()).find((profile) => profile.name === "Work");
  assert.ok(created);
  await profiles.activateProfile(created.id);
  assert.equal(profiles.readActiveMarker(), created.id);
  assert.equal(profiles.activeProfileId(), "default");
});

test("a profile can be renamed, re-described and given a new logo", async () => {
  const created = (await profiles.listProfiles()).find((profile) => profile.name === "Work");
  assert.ok(created);
  const updated = await profiles.updateProfile(created.id, {
    name: "Studio",
    description: "Design studio",
    logo: PNG,
  });
  assert.equal(updated.name, "Studio");
  assert.equal(updated.description, "Design studio");
  assert.ok(updated.updatedAt >= created.updatedAt);
  await assert.rejects(
    () => profiles.updateProfile(created.id, { name: "Default" }),
    /already exists/i,
  );
});

test("the default profile cannot be deleted", async () => {
  await assert.rejects(() => profiles.deleteProfile("default"), /cannot be deleted/i);
});

test("a profile cannot be deleted while it is the activation target", async () => {
  const created = (await profiles.listProfiles()).find((profile) => profile.name === "Studio");
  assert.ok(created);
  await profiles.writeActiveMarker(created.id);
  await assert.rejects(() => profiles.deleteProfile(created.id), /about to become active/i);
});

test("deleting an inactive profile removes its datadir and logo", async () => {
  const created = (await profiles.listProfiles()).find((profile) => profile.name === "Studio");
  assert.ok(created);
  await profiles.writeActiveMarker("default");
  await profiles.deleteProfile(created.id);
  assert.equal(existsSync(join(datadir.profiles, created.id)), false);
  assert.equal(existsSync(join(datadir.profileAssets, created.id)), false);
  const list = await profiles.listProfiles();
  assert.equal(list.some((profile) => profile.id === created.id), false);
});
