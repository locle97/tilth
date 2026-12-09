import { createHash } from "node:crypto";

/** JSON with object keys sorted at every level, so equal arguments give equal digests. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v as Record<string, unknown>)
        .sort()
        .map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

export function argsDigest(input: unknown): string {
  return createHash("sha256").update(canonicalJson(input ?? {})).digest("hex");
}
