/** Resolves external-AI permission from server-read persisted provenance only. */
export type ExternalAIProvenance = { blocked: boolean; provider: "USAJOBS" | "Himalayas" | "unresolved" | null };

const restrictedHosts: Array<{ provider: "USAJOBS" | "Himalayas"; host: string }> = [
  { provider: "USAJOBS", host: "usajobs.gov" },
  { provider: "Himalayas", host: "himalayas.app" },
];

function providerFromUrl(value: string | null | undefined): "USAJOBS" | "Himalayas" | "unresolved" | null {
  if (!value || value.length > 2_000) return null;
  try {
    const url = new URL(value);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
      return /usajobs\.gov|himalayas\.app/i.test(value) ? "unresolved" : null;
    }
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    const exact = restrictedHosts.find((item) => host === item.host || host.endsWith(`.${item.host}`));
    if (exact) return exact.provider;
    return restrictedHosts.some((item) => host.includes(item.host)) ? "unresolved" : null;
  } catch { return /usajobs\.gov|himalayas\.app/i.test(value) ? "unresolved" : null; }
}

export function resolveExternalAIProvenance(input: {
  source?: string | null;
  sourceUrl?: string | null;
  applicationUrl?: string | null;
}): ExternalAIProvenance {
  const byUrl = providerFromUrl(input.sourceUrl) ?? providerFromUrl(input.applicationUrl);
  const source = input.source?.trim().toLowerCase() ?? "";
  if (source === "usajobs") return { blocked: true, provider: "USAJOBS" };
  if (source === "himalayas") return { blocked: true, provider: "Himalayas" };
  if (byUrl) return { blocked: true, provider: byUrl };
  // A manually pasted or unrecognized provider record cannot be proven eligible
  // for external processing. A URL check cannot identify content copied from a
  // restricted provider; that remains an explicit provenance limitation.
  if (source !== "adzuna" && source !== "jobicy") return { blocked: true, provider: "unresolved" };
  return { blocked: false, provider: null };
}

export function isClosedUSAJobsListing(input: {
  source?: string | null;
  expiresAt?: string | null;
  closedAt?: string | null;
}, now = Date.now()): boolean {
  if (input.source?.trim().toLowerCase() !== "usajobs") return false;
  if (input.closedAt) return true;
  if (!input.expiresAt) return false;
  const deadline = Date.parse(input.expiresAt);
  return !Number.isFinite(deadline) || deadline <= now;
}

/** Himalayas content is usable only while the canonical persisted listing is verifiably active. */
export function isInactiveHimalayasListing(input: {
  source?: string | null;
  expiresAt?: string | null;
  closedAt?: string | null;
  redactedAt?: string | null;
  providerIdTombstoned?: boolean;
}, now = Date.now()): boolean {
  if (input.source?.trim().toLowerCase() !== "himalayas") return false;
  if (input.closedAt || input.redactedAt || input.providerIdTombstoned) return true;
  if (!input.expiresAt) return true;
  const deadline = Date.parse(input.expiresAt);
  return !Number.isFinite(deadline) || deadline <= now;
}
