import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { channelLogo, channelLogoSources } from "./logo.ts";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

let server: Server;
let base = "";
let hits = 0;
const caches: string[] = [];

async function freshCache(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mythopus-channel-logo-"));
  caches.push(dir);
  return dir;
}

before(async () => {
  server = createServer((req, res) => {
    hits += 1;
    if (req.url === "/icon.png") {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(PNG);
      return;
    }
    if (req.url === "/page") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<html><body>not an icon</body></html>");
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("missing");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  base = `http://127.0.0.1:${(address as { port: number }).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const dir of caches) await rm(dir, { recursive: true, force: true });
});

test("logo sources come from the brand website, and webchat has none", () => {
  const whatsapp = channelLogoSources("whatsapp");
  assert.equal(whatsapp.length, 2);
  assert.equal(whatsapp[0], "https://www.whatsapp.com/favicon.ico");
  assert.match(whatsapp[1]!, /google\.com\/s2\/favicons.*www\.whatsapp\.com/);
  assert.deepEqual(channelLogoSources("webchat"), []);
});

test("a fetched logo is served from the disk cache on the next request", async () => {
  const cache = await freshCache();
  const url = `${base}/icon.png`;
  const before = hits;
  const first = await channelLogo("telegram", cache, { sources: [url], now: () => 1_000 });
  assert.ok(first);
  assert.deepEqual(first.body, PNG);
  assert.equal(first.contentType, "image/png");
  assert.equal(first.source, url);
  assert.equal(hits, before + 1);

  const stored = JSON.parse(await readFile(join(cache, "channel-logos", "telegram.json"), "utf8"));
  assert.equal(stored.contentType, "image/png");
  assert.equal(stored.source, url);
  assert.equal(stored.fetchedAt, 1_000);

  const second = await channelLogo("telegram", cache, { sources: [url], now: () => 2_000 });
  assert.ok(second);
  assert.deepEqual(second.body, PNG);
  assert.equal(second.source, "cache");
  assert.equal(hits, before + 1, "the second request must not touch the network");
});

test("a broken source falls through to the next one", async () => {
  const cache = await freshCache();
  const logo = await channelLogo("slack", cache, { sources: [`${base}/missing`, `${base}/icon.png`] });
  assert.ok(logo);
  assert.deepEqual(logo.body, PNG);
  assert.equal(logo.source, `${base}/icon.png`);
});

test("non-image and missing responses yield no logo", async () => {
  const cache = await freshCache();
  const logo = await channelLogo("discord", cache, { sources: [`${base}/missing`, `${base}/page`] });
  assert.equal(logo, null);
});

test("an expired cache entry is fetched again", async () => {
  const cache = await freshCache();
  const url = `${base}/icon.png`;
  const before = hits;
  const first = await channelLogo("wechat", cache, { sources: [url], ttlMs: 1_000, now: () => 10_000 });
  assert.equal(first?.source, url);
  const cached = await channelLogo("wechat", cache, { sources: [url], ttlMs: 1_000, now: () => 10_500 });
  assert.equal(cached?.source, "cache");
  const expired = await channelLogo("wechat", cache, { sources: [url], ttlMs: 1_000, now: () => 12_000 });
  assert.equal(expired?.source, url);
  assert.equal(hits, before + 2);
});

test("the built-in webchat never hits the network", async () => {
  const cache = await freshCache();
  const before = hits;
  assert.equal(await channelLogo("webchat", cache), null);
  assert.equal(hits, before);
});
