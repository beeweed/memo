import { repo } from "../db/repo.ts";
import { newId } from "../util/ids.ts";
import type { ModelInfo, ProviderConfig, ProviderErrorClass } from "../providers/types.ts";
import type { Combo, FailoverEntry, ResilienceFailure } from "./types.ts";

export const FAILOVER_FALLBACKS_KEY = "failover_fallbacks";
export const FAILOVER_COMBOS_KEY = "failover_combos";
export const FAILOVER_RESILIENCE_KEY = "failover_resilience";
export const DEFAULT_COMBO_KEY = "default_combo";
/** A failed candidate is skipped for this long, then becomes eligible again automatically. */
export const PROVIDER_COOLDOWN_MS = 5 * 60_000;

interface ConfigCache {
  fallbacks: FailoverEntry[];
  combos: Combo[];
}

let configCache: ConfigCache | null = null;
let configLoad: Promise<ConfigCache> | null = null;

function readJson(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function normalizeEntry(value: unknown): FailoverEntry | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as { providerId?: unknown; modelId?: unknown };
  if (typeof entry.providerId !== "string" || !entry.providerId.trim()) return null;
  if (typeof entry.modelId !== "string" || !entry.modelId.trim()) return null;
  return { providerId: entry.providerId.trim(), modelId: entry.modelId.trim() };
}

export function normalizeFallbacks(value: unknown): FailoverEntry[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: FailoverEntry[] = [];
  for (const raw of value) {
    const entry = normalizeEntry(raw);
    if (!entry) continue;
    const key = `${entry.providerId}\u0000${entry.modelId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

function normalizeCombo(value: unknown): Combo | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<Combo>;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (!name) return null;
  const entries = normalizeFallbacks(raw.entries);
  if (!entries.length) return null;
  const now = Date.now();
  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : newId("combo"),
    name,
    logo: typeof raw.logo === "string" && raw.logo.trim() ? raw.logo.trim() : "layers",
    entries,
    createdAt: typeof raw.createdAt === "number" ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : now,
  };
}

export function normalizeCombos(value: unknown): Combo[] {
  if (!Array.isArray(value)) return [];
  const out: Combo[] = [];
  const names = new Set<string>();
  for (const raw of value) {
    const combo = normalizeCombo(raw);
    if (!combo) continue;
    const nameKey = combo.name.toLowerCase();
    if (names.has(nameKey)) continue;
    names.add(nameKey);
    out.push(combo);
  }
  return out;
}

async function loadConfig(): Promise<ConfigCache> {
  if (configCache) return configCache;
  if (!configLoad) {
    configLoad = (async () => {
      const [fallbacksRaw, combosRaw] = await Promise.all([
        repo.getSetting(FAILOVER_FALLBACKS_KEY),
        repo.getSetting(FAILOVER_COMBOS_KEY),
      ]);
      const config = {
        fallbacks: normalizeFallbacks(readJson(fallbacksRaw)),
        combos: normalizeCombos(readJson(combosRaw)),
      };
      configCache = config;
      return config;
    })().finally(() => {
      configLoad = null;
    });
  }
  return configLoad;
}

export function invalidateFailoverConfig() {
  configCache = null;
}

export async function loadFailoverConfig(): Promise<ConfigCache> {
  return loadConfig();
}

export async function saveFallbacks(fallbacks: FailoverEntry[]): Promise<FailoverEntry[]> {
  const normalized = normalizeFallbacks(fallbacks);
  await repo.setSetting(FAILOVER_FALLBACKS_KEY, JSON.stringify(normalized));
  invalidateFailoverConfig();
  return normalized;
}

export async function saveCombos(combos: Combo[]): Promise<Combo[]> {
  const normalized = normalizeCombos(combos);
  await repo.setSetting(FAILOVER_COMBOS_KEY, JSON.stringify(normalized));
  invalidateFailoverConfig();
  return normalized;
}

export async function findCombo(id: string | null | undefined): Promise<Combo | null> {
  if (!id) return null;
  const { combos } = await loadConfig();
  return combos.find((combo) => combo.id === id) ?? null;
}

// ---- global resilience -------------------------------------------------

let resilience: Map<string, ResilienceFailure> | null = null;
let resilienceLoad: Promise<Map<string, ResilienceFailure>> | null = null;
let persistQueue: Promise<void> = Promise.resolve();

function failureKey(providerId: string, modelId: string): string {
  return `${providerId}\u0000${modelId}`;
}

function normalizeFailure(value: unknown): ResilienceFailure | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<ResilienceFailure>;
  if (typeof raw.providerId !== "string" || !raw.providerId) return null;
  if (typeof raw.modelId !== "string" || !raw.modelId) return null;
  return {
    providerId: raw.providerId,
    providerName: typeof raw.providerName === "string" ? raw.providerName : raw.providerId,
    modelId: raw.modelId,
    modelName: typeof raw.modelName === "string" ? raw.modelName : raw.modelId,
    errorClass: (typeof raw.errorClass === "string" ? raw.errorClass : "unknown") as ProviderErrorClass,
    message: typeof raw.message === "string" ? raw.message : "",
    at: typeof raw.at === "number" ? raw.at : Date.now(),
    count: typeof raw.count === "number" && raw.count > 0 ? raw.count : 1,
  };
}

async function loadResilience(): Promise<Map<string, ResilienceFailure>> {
  if (resilience) return resilience;
  if (!resilienceLoad) {
    resilienceLoad = (async () => {
      const raw = await repo.getSetting(FAILOVER_RESILIENCE_KEY);
      const map = new Map<string, ResilienceFailure>();
      const parsed = readJson(raw);
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          const failure = normalizeFailure(entry);
          if (failure) map.set(failureKey(failure.providerId, failure.modelId), failure);
        }
      }
      resilience = map;
      return map;
    })().finally(() => {
      resilienceLoad = null;
    });
  }
  return resilienceLoad;
}

function persistResilience(map: Map<string, ResilienceFailure>): Promise<void> {
  const data = JSON.stringify([...map.values()]);
  persistQueue = persistQueue
    .catch(() => undefined)
    .then(() => repo.setSetting(FAILOVER_RESILIENCE_KEY, data))
    .catch(() => undefined);
  return persistQueue;
}

export function isCoolingDown(failure: ResilienceFailure, now = Date.now()): boolean {
  return now - failure.at < PROVIDER_COOLDOWN_MS;
}

export async function listResilience(): Promise<ResilienceFailure[]> {
  const map = await loadResilience();
  const now = Date.now();
  return [...map.values()].filter((failure) => isCoolingDown(failure, now)).toSorted((a, b) => b.at - a.at);
}

export async function isQuarantined(providerId: string, modelId: string): Promise<boolean> {
  const map = await loadResilience();
  const failure = map.get(failureKey(providerId, modelId));
  return Boolean(failure && isCoolingDown(failure));
}

export async function markProviderFailure(
  provider: ProviderConfig,
  model: ModelInfo,
  errorClass: ProviderErrorClass,
  message: string,
): Promise<void> {
  const map = await loadResilience();
  const key = failureKey(provider.id, model.id);
  const existing = map.get(key);
  map.set(key, {
    providerId: provider.id,
    providerName: provider.name,
    modelId: model.id,
    modelName: model.name ?? model.id,
    errorClass,
    message: message.slice(0, 500),
    at: Date.now(),
    count: existing && isCoolingDown(existing) ? existing.count + 1 : 1,
  });
  await persistResilience(map);
}

export async function markProviderSuccess(providerId: string, modelId: string): Promise<void> {
  const map = await loadResilience();
  if (!map.delete(failureKey(providerId, modelId))) return;
  await persistResilience(map);
}

export async function resetResilience(providerId?: string, modelId?: string): Promise<ResilienceFailure[]> {
  const map = await loadResilience();
  if (providerId && modelId) map.delete(failureKey(providerId, modelId));
  else if (providerId) {
    for (const [key, failure] of map) {
      if (failure.providerId === providerId) map.delete(key);
    }
  } else map.clear();
  await persistResilience(map);
  return listResilience();
}

export async function getFailoverConfigView() {
  const [{ fallbacks, combos }, resilienceList] = await Promise.all([loadConfig(), listResilience()]);
  return { fallbacks, combos, resilience: resilienceList };
}
