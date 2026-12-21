import { Loader2, Play } from "lucide-react";

export function canContinueStatus(status: string | null | undefined): boolean {
  return status === "aborted" || status === "interrupted" || status === "error";
}

export function ContinueButton({
  onContinue,
  busy = false,
  label = "Continue",
  title,
}: {
  onContinue: () => void;
  busy?: boolean;
  label?: string;
  title?: string;
}) {
  return (
    <button type="button" className="btn continue-btn" onClick={onContinue} disabled={busy} title={title}>
      {busy ? <Loader2 size={12} className="spin" /> : <Play size={12} />}
      {busy ? "Continuing…" : label}
    </button>
  );
}

export function ContinueBar({
  onContinue,
  busy = false,
  hint = "The run stopped before it finished.",
}: {
  onContinue: () => void;
  busy?: boolean;
  hint?: string;
}) {
  return (
    <div className="continue-bar" role="status">
      <ContinueButton onContinue={onContinue} busy={busy} />
      <span className="continue-bar-hint">{hint}</span>
    </div>
  );
}
