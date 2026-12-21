import type { StreamChunk } from "../providers/types.ts";
import type { AgentEvent } from "../session/events.ts";

export * from "./types.ts";
export * from "./store.ts";
export * from "./plan.ts";

/** Map a provider switch chunk to the persisted session event. */
export function providerEventFromChunk(
  chunk: Extract<StreamChunk, { type: "provider_active" | "provider_failover" }>,
): AgentEvent {
  if (chunk.type === "provider_active") {
    return {
      type: "provider_active",
      providerId: chunk.provider.id,
      providerName: chunk.provider.name,
      modelId: chunk.model.id,
      modelName: chunk.model.name ?? chunk.model.id,
      index: chunk.index,
      total: chunk.total,
      mode: chunk.mode,
      comboId: chunk.comboId ?? null,
      comboName: chunk.comboName ?? null,
      comboLogo: chunk.comboLogo ?? null,
      chain: chunk.chain,
    };
  }
  return {
    type: "provider_failover",
    fromProviderId: chunk.fromProviderId,
    fromProviderName: chunk.fromProviderName,
    fromModelId: chunk.fromModelId,
    fromModelName: chunk.fromModelName,
    providerId: chunk.provider.id,
    providerName: chunk.provider.name,
    modelId: chunk.model.id,
    modelName: chunk.model.name ?? chunk.model.id,
    index: chunk.index,
    total: chunk.total,
    mode: chunk.mode,
    comboId: chunk.comboId ?? null,
    comboName: chunk.comboName ?? null,
    comboLogo: chunk.comboLogo ?? null,
    chain: chunk.chain,
    errorClass: chunk.errorClass,
    message: chunk.message,
    discardPartial: chunk.discardPartial,
  };
}
