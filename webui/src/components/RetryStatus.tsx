import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, RefreshCw } from "lucide-react";
import type { RetryAttempt, RetryNotice } from "../lib/types.ts";

const CLASS_LABELS: Record<string, string> = {
  network: "Network error",
  timeout: "Request timed out",
  rate_limit: "Rate limited",
  server: "Provider error",
  auth: "Authentication failed",
  invalid_request: "Invalid request",
  context_length: "Context too long",
  quota: "Quota exceeded",
  aborted: "Stopped",
  unknown: "Unexpected error",
};

function errorLabel(errorClass: string): string {
  return CLASS_LABELS[errorClass] ?? errorClass.replace(/_/g, " ");
}

function formatDelay(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

/** Milliseconds left in the current wait; the interval only drives the render. */
export function useRetryRemaining(retry: RetryNotice | null): number {
  const [now, setNow] = useState(() => Date.now());
  const active = Boolean(retry);
  const key = retry ? `${retry.retryId}:${retry.attempt}:${retry.at}` : "";

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [active, key]);

  if (!retry) return 0;
  return Math.max(0, retry.remainingMs - Math.max(0, now - retry.at));
}

function RetryAttemptList({ attempts }: { attempts: RetryAttempt[] }) {
  return (
    <ol className="retry-attempts">
      {attempts.map((attempt, index) => (
        <li className="retry-attempt" key={`${attempt.retryId}-${attempt.attempt}-${attempt.at}-${index}`}>
          <span className="retry-attempt-index" aria-hidden="true">
            {attempt.attempt}
          </span>
          <div className="retry-attempt-body">
            <div className="retry-attempt-head">
              <span className={`retry-class ${attempt.errorClass}`}>{errorLabel(attempt.errorClass)}</span>
              <span className="retry-attempt-wait">waited {formatDelay(attempt.delayMs)}</span>
            </div>
            <p className="retry-attempt-message" title={attempt.message}>
              {attempt.message || "The provider did not complete the request."}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function RetryHistoryNote({
  attempts,
  state,
}: {
  attempts: RetryAttempt[];
  state: "recovered" | "failed" | "stopped";
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!attempts.length) return null;
  const count = attempts.length;
  const noun = count === 1 ? "retry" : "retries";
  const label =
    state === "recovered"
      ? `Recovered after ${count} ${noun}`
      : state === "stopped"
        ? `Stopped after ${count} ${noun}`
        : `${count} ${noun} failed`;

  return (
    <div className={`retry-note ${state}`}>
      <div className="retry-note-line">
        <span className="retry-note-icon" aria-hidden="true">
          {state === "recovered" ? <Check size={12} /> : <RefreshCw size={12} />}
        </span>
        <span className="retry-note-label">{label}</span>
        <button
          type="button"
          className="retry-details-toggle"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-controls={open ? id : undefined}
        >
          {open ? "Hide" : "Details"}
          <ChevronDown size={12} className={open ? "open" : undefined} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div id={id} className="retry-note-details">
          <RetryAttemptList attempts={attempts} />
        </div>
      )}
    </div>
  );
}

export function RetryComposerStatus({
  retry,
  history = [],
  onAbort,
}: {
  retry: RetryNotice | null;
  history?: RetryAttempt[];
  onAbort?: () => void;
}) {
  const remaining = useRetryRemaining(retry);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const detailsId = useId();

  useEffect(() => {
    if (!retry) setOpen(false);
  }, [retry]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", closeOutside);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", closeOutside);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  if (!retry) return null;
  const seconds = Math.ceil(remaining / 1000);
  const sequence = history.filter((attempt) => attempt.retryId === retry.retryId);
  const previous = sequence.filter((attempt) => attempt.attempt < retry.attempt);

  return (
    <div className={`retry-composer ${open ? "open" : ""}`} ref={root} role="status">
      <div className="retry-composer-row">
        <button
          type="button"
          className="retry-composer-toggle"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-controls={detailsId}
        >
          <RefreshCw size={12} className="spin" aria-hidden="true" />
          <span className="retry-composer-label">Retrying provider request</span>
          <span className="retry-composer-meta">
            attempt {retry.attempt} · {errorLabel(retry.errorClass)}
          </span>
          <span className="retry-composer-time" aria-hidden="true">
            {remaining > 0 ? `${seconds}s` : "now"}
          </span>
          <ChevronDown size={12} className={open ? "open" : undefined} aria-hidden="true" />
        </button>
        {onAbort && (
          <button type="button" className="retry-composer-stop" onClick={onAbort}>
            Stop
          </button>
        )}
      </div>
      {open && (
        <div id={detailsId} className="retry-composer-details">
          <p className="retry-composer-message">
            {retry.message || "The provider did not complete the request."}
          </p>
          {previous.length > 0 && <RetryAttemptList attempts={previous} />}
        </div>
      )}
    </div>
  );
}
