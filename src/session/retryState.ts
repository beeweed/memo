import type { ProviderChainItem, ProviderErrorClass } from "../providers/types.ts";
import type { AgentEvent } from "./events.ts";

/** One failed provider attempt that scheduled a retry. */
export interface RetryAttemptView {
  /** One retry sequence: every attempt of the same model request shares this id. */
  retryId: string;
  messageId: string;
  attempt: number;
  delayMs: number;
  errorClass: ProviderErrorClass;
  message: string;
  discardPartial: boolean;
  /** Event timestamp. */
  at: number;
}

/** The attempt currently waiting for its next try. */
export interface RetryActiveView extends RetryAttemptView {
  /** Milliseconds left in the wait, measured when the snapshot was built. */
  remainingMs: number;
}

export interface FailoverHopView {
  fromProviderId: string;
  fromProviderName: string;
  fromModelId: string;
  fromModelName: string;
  providerId: string;
  providerName: string;
  modelId: string;
  modelName: string;
  errorClass: ProviderErrorClass;
  message: string;
  discardPartial: boolean;
  at: number;
}

export interface FailoverStateView {
  activeProviderId: string | null;
  activeProviderName: string | null;
  activeModelId: string | null;
  activeModelName: string | null;
  mode: "normal" | "fallback" | "combo";
  comboId: string | null;
  comboName: string | null;
  comboLogo: string | null;
  chain: ProviderChainItem[];
  activeIndex: number;
  hops: FailoverHopView[];
}

export interface RetryStateView {
  active: RetryActiveView | null;
  /** Retries in the current turn, oldest first. */
  attempts: RetryAttemptView[];
  /** Combo/fallback state for the current turn, rebuilt from the event log. */
  failover: FailoverStateView;
}

const MAX_FAILOVERS = 20;

function emptyFailover(): FailoverStateView {
  return {
    activeProviderId: null,
    activeProviderName: null,
    activeModelId: null,
    activeModelName: null,
    mode: "normal",
    comboId: null,
    comboName: null,
    comboLogo: null,
    chain: [],
    activeIndex: 0,
    hops: [],
  };
}

const MAX_ATTEMPTS = 50;

/**
 * Tracks retry state for one session/run from its event stream. Kept in memory so snapshots do
 * not have to re-read the event log, and rebuilt from the log after a restart.
 */
export class RetryTracker {
  active: RetryAttemptView | null = null;
  attempts: RetryAttemptView[] = [];
  failover: FailoverStateView = emptyFailover();

  reset() {
    this.active = null;
    this.attempts = [];
    this.failover = emptyFailover();
  }

  applyState(state: RetryStateView) {
    this.active = state.active
      ? {
          retryId: state.active.retryId,
          messageId: state.active.messageId,
          attempt: state.active.attempt,
          delayMs: state.active.delayMs,
          errorClass: state.active.errorClass,
          message: state.active.message,
          discardPartial: state.active.discardPartial,
          at: state.active.at,
        }
      : null;
    this.attempts = state.attempts.map((attempt) => ({ ...attempt }));
    this.failover = state.failover
      ? {
          ...state.failover,
          chain: state.failover.chain.map((item) => ({ ...item })),
          hops: state.failover.hops.map((hop) => ({ ...hop })),
        }
      : emptyFailover();
  }

  apply(event: AgentEvent, ts: number) {
    switch (event.type) {
      case "user_message":
      case "team_message":
      case "retry":
      case "cleared":
        this.reset();
        break;
      case "provider_retry": {
        const attempt: RetryAttemptView = {
          retryId: event.retryId || `legacy_${ts}_${event.messageId}`,
          messageId: event.messageId,
          attempt: event.attempt,
          delayMs: event.delayMs,
          errorClass: event.errorClass,
          message: event.message,
          discardPartial: event.discardPartial,
          at: ts,
        };
        this.active = attempt;
        this.attempts = [...this.attempts, attempt].slice(-MAX_ATTEMPTS);
        break;
      }
      case "provider_active":
        this.failover = {
          activeProviderId: event.providerId,
          activeProviderName: event.providerName,
          activeModelId: event.modelId,
          activeModelName: event.modelName,
          mode: event.mode,
          comboId: event.comboId ?? null,
          comboName: event.comboName ?? null,
          comboLogo: event.comboLogo ?? null,
          chain: event.chain.map((item) => ({ ...item })),
          activeIndex: event.index,
          hops: this.failover.hops,
        };
        break;
      case "provider_failover": {
        const hop: FailoverHopView = {
          fromProviderId: event.fromProviderId,
          fromProviderName: event.fromProviderName,
          fromModelId: event.fromModelId,
          fromModelName: event.fromModelName,
          providerId: event.providerId,
          providerName: event.providerName,
          modelId: event.modelId,
          modelName: event.modelName,
          errorClass: event.errorClass,
          message: event.message,
          discardPartial: event.discardPartial,
          at: ts,
        };
        this.failover = {
          activeProviderId: event.providerId,
          activeProviderName: event.providerName,
          activeModelId: event.modelId,
          activeModelName: event.modelName,
          mode: event.mode,
          comboId: event.comboId ?? null,
          comboName: event.comboName ?? null,
          comboLogo: event.comboLogo ?? null,
          chain: event.chain.map((item) => ({ ...item })),
          activeIndex: event.index,
          hops: [...this.failover.hops, hop].slice(-MAX_FAILOVERS),
        };
        break;
      }
      case "text_delta":
      case "reasoning_delta":
      case "tool_call":
      case "error":
        this.active = null;
        break;
      case "message_end":
        // A retry close only ends the discarded attempt; the wait continues.
        if (event.finishReason !== "retry") this.active = null;
        break;
      case "status":
        if (event.status !== "running") this.active = null;
        break;
      default:
        break;
    }
  }

  snapshot(now = Date.now()): RetryStateView {
    return {
      active: this.active
        ? {
            ...this.active,
            remainingMs: Math.max(0, this.active.at + this.active.delayMs - now),
          }
        : null,
      attempts: this.attempts,
      failover: {
        ...this.failover,
        chain: this.failover.chain.map((item) => ({ ...item })),
        hops: this.failover.hops.map((hop) => ({ ...hop })),
      },
    };
  }
}

export function readRetryState(
  events: { seq: number; type: string; data: string; ts: number }[],
  now = Date.now(),
): RetryStateView {
  const tracker = new RetryTracker();
  for (const ev of events) {
    let payload: AgentEvent;
    try {
      payload = JSON.parse(ev.data) as AgentEvent;
    } catch {
      continue;
    }
    tracker.apply(payload, ev.ts);
  }
  return tracker.snapshot(now);
}
