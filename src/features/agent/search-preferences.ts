import type { Tables } from "@/integrations/supabase/types";

type Profile = Tables<"candidate_profiles">;
type Resume = Pick<Tables<"resumes">, "id" | "is_default" | "archived_at" | "deletion_pending_at">;

export type SearchPreferences = {
  searchMode: Profile["search_mode"];
  location: string;
  radiusMiles: 10 | 25 | 50;
  targetTitles: string[];
  experienceLevel: Profile["experience_level"];
  resumeSelectionMode: "manual" | "automatic";
  resumeId: string;
};

const STORAGE_PREFIX = "candid-fit-finder:search-preferences:v1:";

export function defaultSearchPreferences(profile: Pick<Profile, "search_mode" | "preferred_location" | "preferred_titles" | "experience_level"> | null, resumes: Resume[]): SearchPreferences {
  const active = resumes.filter((resume) => !resume.archived_at && !resume.deletion_pending_at);
  return {
    searchMode: profile?.search_mode ?? "both",
    location: profile?.preferred_location ?? "",
    radiusMiles: 25,
    targetTitles: profile?.preferred_titles.slice(0, 3) ?? [],
    experienceLevel: profile?.experience_level ?? null,
    resumeSelectionMode: "manual",
    resumeId: active.find((resume) => resume.is_default)?.id ?? active[0]?.id ?? "",
  };
}

function storageKey(userId: string): string {
  return `${STORAGE_PREFIX}${userId}`;
}

function validSearchMode(value: unknown): value is Profile["search_mode"] {
  return value === "remote" || value === "nearby" || value === "both";
}

function validExperienceLevel(value: unknown): value is Profile["experience_level"] {
  return value === null || value === "entry" || value === "mid" || value === "senior";
}

export function loadSearchPreferences(userId: string, resumes: Resume[], fallback: SearchPreferences): SearchPreferences {
  if (typeof window === "undefined" || !userId) return fallback;
  let stored: unknown;
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return fallback;
    stored = JSON.parse(raw) as unknown;
  } catch {
    return fallback;
  }
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return fallback;
  const value = stored as Record<string, unknown>;
  const active = resumes.filter((resume) => !resume.archived_at && !resume.deletion_pending_at);
  const activeIds = new Set(active.map((resume) => resume.id));
  const rawTitles = Array.isArray(value.targetTitles) ? value.targetTitles : null;
  const targetTitles = rawTitles?.filter((title): title is string => typeof title === "string")
    .map((title) => title.trim()).filter(Boolean).slice(0, 3) ?? fallback.targetTitles;
  const titlesValid = rawTitles !== null && rawTitles.length <= 3 && rawTitles.every((title) => typeof title === "string") && targetTitles.join(", ").length <= 320;
  const resumeSelectionMode = value.resumeSelectionMode === "automatic" && active.length > 0 ? "automatic" : "manual";
  const storedResumeId = typeof value.resumeId === "string" && activeIds.has(value.resumeId) ? value.resumeId : fallback.resumeId;

  return {
    searchMode: validSearchMode(value.searchMode) ? value.searchMode : fallback.searchMode,
    location: typeof value.location === "string" && value.location.length <= 200 ? value.location : fallback.location,
    radiusMiles: value.radiusMiles === 10 || value.radiusMiles === 25 || value.radiusMiles === 50 ? value.radiusMiles : fallback.radiusMiles,
    targetTitles: titlesValid ? targetTitles : fallback.targetTitles,
    experienceLevel: validExperienceLevel(value.experienceLevel) ? value.experienceLevel : fallback.experienceLevel,
    resumeSelectionMode,
    resumeId: storedResumeId,
  };
}

export function saveSearchPreferences(userId: string, preferences: SearchPreferences, resumes: Resume[]): void {
  if (typeof window === "undefined" || !userId) return;
  const activeIds = new Set(resumes.filter((resume) => !resume.archived_at && !resume.deletion_pending_at).map((resume) => resume.id));
  const safe: SearchPreferences = {
    ...preferences,
    location: preferences.location.slice(0, 200),
    targetTitles: preferences.targetTitles.slice(0, 3).map((title) => title.slice(0, 160)),
    resumeSelectionMode: preferences.resumeSelectionMode === "automatic" && activeIds.size ? "automatic" : "manual",
    resumeId: activeIds.has(preferences.resumeId) ? preferences.resumeId : "",
  };
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(safe));
  } catch {
    // Search preferences are a convenience; storage failures must not block search.
  }
}

/** Remove only the specified account's browser-local search preferences. */
export function clearSearchPreferences(userId: string): boolean {
  if (typeof window === "undefined" || !userId) return false;
  try {
    window.localStorage.removeItem(storageKey(userId));
    return true;
  } catch {
    return false;
  }
}
