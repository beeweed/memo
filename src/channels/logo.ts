import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { CHANNEL_CATALOG } from "./catalog.ts";
import type { ChannelKind } from "./types.ts";
import { createLogger } from "../util/logger.ts";

const log = createLogger("channels-logo");

const MAX_BYTES = 512 * 1024;
const FETCH_TIMEOUT_MS = 10_000;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const USER_AGENT = "Mozilla/5.0 (compatible; Mythopus/1.0; channel card logo)";

export interface ChannelLogo {
  body: Buffer;
  contentType: string;
  /** URL the bytes came from, or `cache` for a cached copy. */
  source: string;
  fetchedAt: number;
}

export interface ChannelLogoOptions {
  /** Remote candidates in order; tests point these at a local server. */
  sources?: string[];
  ttlMs?: number;
  now?: () => number;
}

interface StoredLogo {
  contentType: string;
  source: string;
  fetchedAt: number;
  /** base64 */
  data: string;
}

/** Host of the brand website, or "" when the entry has none (the built-in webchat). */
function brandHost(kind: ChannelKind): string {
  const website = CHANNEL_CATALOG[kind]?.website;
  if (!website) return "";
  try {
    const url = new URL(website);
    return url.protocol === "http:" || url.protocol === "https:" ? url.hostname : "";
  } catch {
    return "";
  }
}

/**
 * Where the real mark for a channel lives. The brand's own favicon is tried first; some sites
 * (Discord among them) publish no icon at the root, so Google's favicon resolver follows.
 * The built-in webchat has no external site and is drawn with the app mark instead.
 */
export function channelLogoSources(kind: ChannelKind): string[] {
  const host = brandHost(kind);
  if (!host) return [];
  return [
    `https://${host}/favicon.ico`,
    `https://www.google.com/s2/favicons?sz=128&domain=${encodeURIComponent(host)}`,
  ];
}

async function download(url: string): Promise<{ body: Buffer; contentType: string } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "user-agent": USER_AGENT,
        accept: "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5",
      },
    });
    if (!res.ok) return null;
    const contentType = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!contentType.startsWith("image/")) return null;
    const body = Buffer.from(await res.arrayBuffer());
    if (!body.length || body.length > MAX_BYTES) return null;
    return { body, contentType };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function cacheFile(cacheDir: string, kind: ChannelKind): string {
  return join(cacheDir, "channel-logos", `${kind}.json`);
}

/**
 * The channel's brand mark, cached on disk. Fetching happens server-side so the browser never
 * hotlinks a brand site (WhatsApp answers cross-site favicon requests with 400) and the card
 * still renders when the machine is offline after the first fetch.
 */
export async function channelLogo(
  kind: ChannelKind,
  cacheDir: string,
  options: ChannelLogoOptions = {},
): Promise<ChannelLogo | null> {
  const ttlMs = options.ttlMs ?? CACHE_TTL_MS;
  const now = options.now ?? Date.now;
  const sources = options.sources ?? channelLogoSources(kind);
  if (!sources.length) return null;
  const file = cacheFile(cacheDir, kind);

  if (ttlMs > 0) {
    try {
      const stored = JSON.parse(await readFile(file, "utf8")) as StoredLogo;
      if (stored.fetchedAt && now() - stored.fetchedAt < ttlMs && stored.data) {
        return {
          body: Buffer.from(stored.data, "base64"),
          contentType: stored.contentType,
          source: "cache",
          fetchedAt: stored.fetchedAt,
        };
      }
    } catch {
      // No usable cache entry; fall through to the network.
    }
  }

  for (const url of sources) {
    const hit = await download(url);
    if (!hit) continue;
    const stored: StoredLogo = {
      contentType: hit.contentType,
      source: url,
      fetchedAt: now(),
      data: hit.body.toString("base64"),
    };
    try {
      await mkdir(join(cacheDir, "channel-logos"), { recursive: true });
      await writeFile(file, JSON.stringify(stored));
    } catch (err) {
      log.warn(`could not cache ${kind} logo: ${(err as Error).message}`);
    }
    return { body: hit.body, contentType: hit.contentType, source: url, fetchedAt: stored.fetchedAt };
  }
  return null;
}
