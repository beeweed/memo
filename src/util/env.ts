/**
 * Environment lookup with compatibility for the original variable prefix.
 *
 * `MYTHOPUS_<name>` is the current variable; `MYTHGRAM_<name>` is still read so a deployment
 * configured before the first rename keeps working.
 */
const LEGACY_PREFIXES = ["MYTHGRAM_"] as const;

export function env(name: string): string | undefined {
  const current = process.env[`MYTHOPUS_${name}`];
  if (current !== undefined && current !== "") return current;
  for (const prefix of LEGACY_PREFIXES) {
    const value = process.env[`${prefix}${name}`];
    if (value !== undefined && value !== "") return value;
  }
  return current;
}
