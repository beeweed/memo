import assert from "node:assert/strict";
import test from "node:test";
import {
  generateIdenticon,
  identiconDataUrl,
  identiconDesign,
  isLogoSeed,
  normalizeLogoSeed,
  randomLogoSeed,
} from "./identicon.ts";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngSize(png: Buffer): { width: number; height: number } {
  // Signature (8) + chunk length (4) + "IHDR" (4) = width starts at byte 16.
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

test("a seed always renders the same logo", () => {
  const first = generateIdenticon("a1b2c3d4e5f60718");
  const second = generateIdenticon("a1b2c3d4e5f60718");
  assert.deepEqual(first, second);
  // The same seed in another case or with padding is the same logo, so a URL cannot render a
  // design the stored file does not have.
  assert.deepEqual(generateIdenticon("A1B2C3D4E5F60718"), first);
  assert.deepEqual(generateIdenticon("  a1b2c3d4e5f60718  "), first);
});

test("different seeds render different logos", () => {
  const seeds = ["aaaaaa", "bbbbbb", "cccccc", "dddddd", "eeeeee"];
  const logos = seeds.map((seed) => generateIdenticon(seed).toString("base64"));
  assert.equal(new Set(logos).size, seeds.length);
});

test("the logo is a valid square PNG", () => {
  const png = generateIdenticon("feedface12345678");
  assert.deepEqual(png.subarray(0, 8), PNG_SIGNATURE);
  assert.equal(png.subarray(12, 16).toString("latin1"), "IHDR");
  const { width, height } = pngSize(png);
  assert.equal(width, height);
  assert.equal(width % 7, 0);
  assert.ok(width >= 100 && width <= 512);
  assert.equal(png.subarray(png.length - 8, png.length - 4).toString("latin1"), "IEND");
});

test("the design is mirrored and never nearly empty", () => {
  for (let index = 0; index < 200; index += 1) {
    const design = identiconDesign(randomLogoSeed());
    assert.equal(design.blocks.length, 5);
    for (const row of design.blocks) {
      assert.equal(row.length, 5);
      assert.equal(row[0], row[4]);
      assert.equal(row[1], row[3]);
    }
    assert.ok(design.blocks.flat().filter(Boolean).length >= 5);
  }
});

test("a data URL wraps the same PNG", () => {
  const seed = "0f1e2d3c4b5a6978";
  const url = identiconDataUrl(seed);
  assert.match(url, /^data:image\/png;base64,/);
  assert.deepEqual(Buffer.from(url.split(",")[1], "base64"), generateIdenticon(seed));
});

test("seeds are generated, validated and normalized", () => {
  const seed = randomLogoSeed();
  assert.match(seed, /^[a-f0-9]{16}$/);
  assert.notEqual(seed, randomLogoSeed());
  assert.equal(isLogoSeed(seed), true);
  assert.equal(isLogoSeed("ab"), false);
  assert.equal(isLogoSeed("not a seed"), false);
  assert.equal(normalizeLogoSeed(`  ${seed.toUpperCase()}  `), seed);
  assert.throws(() => normalizeLogoSeed("../etc/passwd"), /valid generated logo/i);
});
