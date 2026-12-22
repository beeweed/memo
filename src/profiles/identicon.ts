/**
 * Deterministic profile logos, generated from a seed.
 *
 * The shape is a GitHub-style identicon: a 5×5 block grid whose left three columns are mirrored
 * onto the right, drawn in a hue derived from the seed on a light tile. Nothing here is
 * hand-drawn — every pixel comes from the seed's hash, so any seed yields a stable logo and a new
 * seed yields a new one.
 *
 * The PNG is written by hand (IHDR/IDAT/IEND + CRC32) on top of `node:zlib`, so the app keeps its
 * no-native-build promise and boot does not pay for an image library.
 */
import { createHash, randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";
import { crc32 } from "../storage/zip.ts";

/** Rendered edge in pixels. 252 = 7 units of 36px (5 blocks + one unit of padding on each side). */
export const IDENTICON_SIZE = 252;

const UNITS = 7;
const BLOCKS = 5;
/** Generated columns; the rest are mirrored so the logo reads symmetrically. */
const MIRROR_COLUMNS = 3;
/** Never render an almost-empty tile: sparse hashes are topped up to this many blocks. */
const MIN_FILLED_CELLS = 5;
/** GitHub's identicon tile, so the result reads like a default avatar. */
const BACKGROUND: Rgb = [240, 240, 240];

export const LOGO_SEED_PATTERN = /^[a-z0-9]{6,64}$/i;

type Rgb = [number, number, number];

export function randomLogoSeed(): string {
  return randomBytes(8).toString("hex");
}

export function isLogoSeed(value: unknown): value is string {
  return typeof value === "string" && LOGO_SEED_PATTERN.test(value);
}

/** Validate a seed coming from a request; throws with an actionable message. */
export function normalizeLogoSeed(value: unknown): string {
  if (typeof value !== "string" || !LOGO_SEED_PATTERN.test(value.trim())) {
    throw new Error("Pick a valid generated logo, or upload an image instead.");
  }
  return value.trim().toLowerCase();
}

function hslToRgb(hue: number, saturation: number, lightness: number): Rgb {
  const c = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const h = (((hue % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const [r1, g1, b1] =
    h < 1
      ? [c, x, 0]
      : h < 2
        ? [x, c, 0]
        : h < 3
          ? [0, c, x]
          : h < 4
            ? [0, x, c]
            : h < 5
              ? [x, 0, c]
              : [c, 0, x];
  const m = lightness - c / 2;
  return [Math.round((r1 + m) * 255), Math.round((g1 + m) * 255), Math.round((b1 + m) * 255)];
}

interface IdenticonDesign {
  /** Row-major 5×5 fill mask. */
  blocks: boolean[][];
  foreground: Rgb;
  background: Rgb;
}

/** The full design for a seed: shape plus colours, all derived from one SHA-256 hash. */
export function identiconDesign(seed: string): IdenticonDesign {
  // Trim + lowercase so `/logos/ABC123.png` and a stored `abc123` are the same logo.
  const hash = createHash("sha256").update(seed.trim().toLowerCase(), "utf8").digest();
  const bits = (hash[6] << 8) | hash[7];
  const cells = Array.from({ length: BLOCKS * MIRROR_COLUMNS }, (_, index) => Boolean((bits >> index) & 1));
  // A seed whose hash happens to set almost no bits would render a nearly empty tile. Top it up
  // deterministically (walking the same bit space from a hash offset) so every logo reads as one.
  let filled = cells.filter(Boolean).length;
  if (filled < MIN_FILLED_CELLS) {
    const offset = hash[8] % cells.length;
    for (let step = 0; step < cells.length && filled < MIN_FILLED_CELLS; step += 1) {
      const index = (offset + step) % cells.length;
      if (!cells[index]) {
        cells[index] = true;
        filled += 1;
      }
    }
  }
  const blocks: boolean[][] = [];
  for (let row = 0; row < BLOCKS; row += 1) {
    const line = Array.from({ length: BLOCKS }, () => false);
    for (let column = 0; column < MIRROR_COLUMNS; column += 1) {
      const on = cells[row * MIRROR_COLUMNS + column];
      line[column] = on;
      line[BLOCKS - 1 - column] = on;
    }
    blocks.push(line);
  }
  const hue = ((hash[0] << 8) | hash[1]) % 360;
  const saturation = 0.55 + (hash[2] % 20) / 100;
  const lightness = 0.42 + (hash[3] % 16) / 100;
  return { blocks, foreground: hslToRgb(hue, saturation, lightness), background: BACKGROUND };
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const name = Buffer.from(type, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

/** 8-bit RGB, no interlacing, one filter byte (0 = none) per scanline. */
export function encodePng(width: number, height: number, pixels: Buffer): Buffer {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Render a seed to a PNG buffer. Same seed and size always produce the same bytes. */
export function generateIdenticon(seed: string, size = IDENTICON_SIZE): Buffer {
  const design = identiconDesign(seed);
  const unit = Math.max(2, Math.round(size / UNITS));
  const edge = unit * UNITS;
  const pixels = Buffer.alloc(edge * edge * 3);
  const [br, bg, bb] = design.background;
  for (let i = 0; i < edge * edge; i += 1) {
    pixels[i * 3] = br;
    pixels[i * 3 + 1] = bg;
    pixels[i * 3 + 2] = bb;
  }
  const [fr, fg, fb] = design.foreground;
  const fill = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const offset = (y * edge + x) * 3;
        pixels[offset] = fr;
        pixels[offset + 1] = fg;
        pixels[offset + 2] = fb;
      }
    }
  };
  for (let row = 0; row < BLOCKS; row += 1) {
    for (let column = 0; column < BLOCKS; column += 1) {
      if (!design.blocks[row][column]) continue;
      const x = unit + column * unit;
      const y = unit + row * unit;
      fill(x, y, x + unit, y + unit);
    }
  }
  return encodePng(edge, edge, pixels);
}

/** Data URL for the same image, used when a caller needs an inline logo. */
export function identiconDataUrl(seed: string, size = IDENTICON_SIZE): string {
  return `data:image/png;base64,${generateIdenticon(seed, size).toString("base64")}`;
}
