import type { ModelInfo, ProviderConfig, ProviderErrorClass } from "../providers/types.ts";

/** One provider/model pair in a fallback chain or combo. */
export interface FailoverEntry {
  providerId: string;
  modelId: string;
}

export interface Combo {
  id: string;
  name: string;
  /** A key from the UI's pre-built logo catalogue. */
  logo: string;
  entries: FailoverEntry[];
  createdAt: number;
  updatedAt: number;
}

export interface ResilienceFailure {
  providerId: string;
  providerName: string;
  modelId: string;
  modelName: string;
  errorClass: ProviderErrorClass;
  message: string;
  at: number;
  count: number;
}

export type FailoverMode = "normal" | "fallback" | "combo";

export interface FailoverCandidate {
  provider: ProviderConfig;
  model: ModelInfo;
}

export interface FailoverSkipped {
  providerId: string;
  modelId: string;
  reason: "quarantined" | "missing" | "incomplete";
}

/**
 * Mutable per-run failover cursor. `streamWithRetry` advances `index` when a candidate
 * fails, so every later model call in the same run starts from the active provider.
 */
export interface FailoverState {
  chain: FailoverCandidate[];
  index: number;
  mode: FailoverMode;
  comboId: string | null;
  comboName: string | null;
  comboLogo: string | null;
  skipped: FailoverSkipped[];
}

export interface FailoverConfigView {
  fallbacks: FailoverEntry[];
  combos: Combo[];
  resilience: ResilienceFailure[];
}

export function cloneFailoverState(state: FailoverState): FailoverState {
  return {
    ...state,
    chain: state.chain.map((candidate) => ({
      provider: { ...candidate.provider },
      model: { ...candidate.model },
    })),
    skipped: [...state.skipped],
  };
}
