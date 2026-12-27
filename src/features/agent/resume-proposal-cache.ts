export type CachedResumeProposal = {
  proposal: unknown;
  incomplete?: boolean;
  incompleteFields?: unknown;
  unresolvedCategories?: unknown;
  notDetectedCategories?: unknown;
};

type CacheEntry = {
  ownerId: string;
  sourceHash: string;
  parserRevision: string;
  parserConfigRevision: string;
  provider: string;
  savedAt: number;
  result: CachedResumeProposal;
};

type SessionStore = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
const PREFIX = "cff:resume-proposal:v1:";
const MAX_ENTRY_BYTES = 512_000;
const MAX_OWNER_ENTRIES = 8;

async function sourceHash(source: string): Promise<string> {
  const bytes = new TextEncoder().encode(source);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
function sessionStore(): SessionStore | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function cacheKey(ownerId: string, provider: string, parserRevision: string, parserConfigRevision: string, hash: string): string {
  return `${PREFIX}${ownerId}:${provider}:${parserRevision}:${parserConfigRevision}:${hash}`;
}

function isEntry(value: unknown): value is CacheEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.ownerId === "string" && typeof row.sourceHash === "string" &&
    typeof row.parserRevision === "string" && typeof row.parserConfigRevision === "string" &&
    typeof row.provider === "string" && typeof row.savedAt === "number" &&
    !!row.result && typeof row.result === "object" && !Array.isArray(row.result);
}

/**
 * Cache only the unconfirmed parser proposal in this tab's origin-scoped
 * session storage. The résumé text itself is never copied into the cache.
 */
export async function readResumeProposalCache(input: {
  ownerId: string;
  source: string;
  provider: string;
  parserRevision: string;
  parserConfigRevision: string;
  storage?: SessionStore | null;
}): Promise<CachedResumeProposal | null> {
  const storage = input.storage === undefined ? sessionStore() : input.storage;
  if (!storage || !input.ownerId || !input.source) return null;
  try {
    const hash = await sourceHash(input.source);
    const key = cacheKey(input.ownerId, input.provider, input.parserRevision, input.parserConfigRevision, hash);
    const raw = storage.getItem(key);
    if (!raw || raw.length > MAX_ENTRY_BYTES) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isEntry(parsed) || parsed.ownerId !== input.ownerId || parsed.sourceHash !== hash ||
      parsed.provider !== input.provider || parsed.parserRevision !== input.parserRevision ||
      parsed.parserConfigRevision !== input.parserConfigRevision) {
      storage.removeItem(key);
      return null;
    }
    return parsed.result;
  } catch {
    return null;
  }
}

export async function writeResumeProposalCache(input: {
  ownerId: string;
  source: string;
  provider: string;
  parserRevision: string;
  parserConfigRevision: string;
  result: CachedResumeProposal;
  storage?: SessionStore | null;
}): Promise<boolean> {
  const storage = input.storage === undefined ? sessionStore() : input.storage;
  if (!storage || !input.ownerId || !input.source) return false;
  try {
    const hash = await sourceHash(input.source);
    const key = cacheKey(input.ownerId, input.provider, input.parserRevision, input.parserConfigRevision, hash);
    const entry: CacheEntry = {
      ownerId: input.ownerId,
      sourceHash: hash,
      parserRevision: input.parserRevision,
      parserConfigRevision: input.parserConfigRevision,
      provider: input.provider,
      savedAt: Date.now(),
      result: input.result,
    };
    const serialized = JSON.stringify(entry);
    if (serialized.length > MAX_ENTRY_BYTES) return false;
    storage.setItem(key, serialized);

    const ownerPrefix = `${PREFIX}${input.ownerId}:`;
    const ownerKeys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const itemKey = storage.key(index);
      if (itemKey?.startsWith(ownerPrefix)) ownerKeys.push(itemKey);
    }
    for (const staleKey of ownerKeys.slice(0, Math.max(0, ownerKeys.length - MAX_OWNER_ENTRIES))) storage.removeItem(staleKey);
    return true;
  } catch {
    return false;
  }
}

/** Remove this owner's unconfirmed proposals after permanent library deletion. */
export function clearResumeProposalCache(ownerId: string, storage: SessionStore | null = sessionStore()): boolean {
  if (!storage || !ownerId) return false;
  try {
    const ownerPrefix = `${PREFIX}${ownerId}:`;
    const keys: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const itemKey = storage.key(index);
      if (itemKey?.startsWith(ownerPrefix)) keys.push(itemKey);
    }
    for (const itemKey of keys) storage.removeItem(itemKey);
    return true;
  } catch {
    return false;
  }
}
