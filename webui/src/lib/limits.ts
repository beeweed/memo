/** Parse a token limit typed as `200000`, `128k` or `1m`. Returns null for invalid input. */
export function parseTokenLimit(input: string): number | null {
  const value = input.trim().toLowerCase();
  if (!value) return null;
  const match = value.match(/^([\d.]+)\s*([km])?$/);
  if (!match) return null;
  const n = Number(match[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = match[2];
  if (unit === "k") return Math.round(n * 1_000);
  if (unit === "m") return Math.round(n * 1_000_000);
  return Math.round(n);
}
