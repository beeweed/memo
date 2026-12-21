import type { ModelInfo, ProviderConfig } from "../providers/types.ts";
import { getModels, listProviderSummaries, resolveProvider, type ProviderSummary } from "../providers/service.ts";
import { createLogger } from "../util/logger.ts";
import { findCombo, loadFailoverConfig, listResilience } from "./store.ts";
import type { FailoverCandidate, FailoverEntry, FailoverState, FailoverSkipped } from "./types.ts";

const log = createLogger("failover");

export function isConnectedProvider(provider: ProviderSummary): boolean {
  if (!provider.enabled) return false;
  return provider.hasKey || provider.local === true || !provider.requiresKey;
}

export async function connectedProviders(): Promise<ProviderSummary[]> {
  return (await listProviderSummaries()).filter(isConnectedProvider);
}

function candidateKey(candidate: FailoverCandidate): string {
  return `${candidate.provider.id}\u0000${candidate.model.id}`;
}

async function resolveCandidate(entry: FailoverEntry): Promise<{ candidate: FailoverCandidate | null; reason?: FailoverSkipped["reason"] }> {
  try {
    const provider = await resolveProvider(entry.providerId);
    const models = await getModels(entry.providerId);
    const model = models.find((item) => item.id === entry.modelId);
    if (!model) return { candidate: null, reason: "missing" };
    const incomplete = model.contextWindow == null || model.maxOutput == null || model.vision == null;
    if (incomplete) return { candidate: null, reason: "incomplete" };
    return { candidate: { provider, model } };
  } catch (err) {
    log.debug(`could not resolve ${entry.providerId}/${entry.modelId}: ${(err as Error).message}`);
    return { candidate: null, reason: "missing" };
  }
}

/**
 * Build the ordered candidates for one run. A selected combo replaces the normal chain; otherwise
 * the current provider/model is first and the global fallbacks follow. Quarantined candidates are
 * skipped while at least one healthy candidate remains, so a reset in Settings is never required
 * to make the app usable again.
 */
export async function buildFailoverState(
  provider: ProviderConfig,
  model: ModelInfo,
  comboId?: string | null,
): Promise<FailoverState> {
  const combo = comboId ? await findCombo(comboId) : null;
  const { fallbacks } = await loadFailoverConfig();
  const entries: FailoverEntry[] = combo?.entries.length
    ? combo.entries
    : [{ providerId: provider.id, modelId: model.id }, ...fallbacks];

  const skipped: FailoverSkipped[] = [];
  const candidates: FailoverCandidate[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const { candidate, reason } = await resolveCandidate(entry);
    if (!candidate) {
      skipped.push({ providerId: entry.providerId, modelId: entry.modelId, reason: reason ?? "missing" });
      continue;
    }
    const key = candidateKey(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(candidate);
  }

  // The selected model itself is already resolved, so it is always available even if its row
  // was filtered out by a stale entry.
  if (!candidates.length) {
    candidates.push({ provider, model });
  }

  const quarantined = new Set((await listResilience()).map((failure) => `${failure.providerId}\u0000${failure.modelId}`));
  const healthy = candidates.filter((candidate) => !quarantined.has(candidateKey(candidate)));
  const active = healthy.length ? healthy : candidates;
  for (const candidate of candidates) {
    if (!active.includes(candidate) && quarantined.has(candidateKey(candidate))) {
      skipped.push({ providerId: candidate.provider.id, modelId: candidate.model.id, reason: "quarantined" });
    }
  }

  return {
    chain: active,
    index: 0,
    mode: combo ? "combo" : fallbacks.length ? "fallback" : "normal",
    comboId: combo?.id ?? null,
    comboName: combo?.name ?? null,
    comboLogo: combo?.logo ?? null,
    skipped,
  };
}
