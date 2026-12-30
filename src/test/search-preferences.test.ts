import { beforeEach, describe, expect, it } from "vitest";
import type { Tables } from "@/integrations/supabase/types";
import { clearSearchPreferences, defaultSearchPreferences, loadSearchPreferences, saveSearchPreferences } from "@/features/agent/search-preferences";

const profile = {
  preferred_location: "Los Angeles, CA",
  preferred_titles: ["Software Engineer"],
  experience_level: "entry",
  search_mode: "both",
} as Tables<"candidate_profiles">;

const resume = (id: string, patch: Partial<Pick<Tables<"resumes">, "is_default" | "archived_at" | "deletion_pending_at">> = {}) => ({
  id, is_default: false, archived_at: null, deletion_pending_at: null, ...patch,
});

beforeEach(() => localStorage.clear());

describe("authenticated search preferences", () => {
  it("uses a separate local storage key for each authenticated account", () => {
    const active = [resume("resume-a")];
    const defaults = defaultSearchPreferences(profile, active);
    saveSearchPreferences("user-a", { ...defaults, location: "Pasadena, CA", resumeId: "resume-a" }, active);
    saveSearchPreferences("user-b", { ...defaults, location: "San Diego, CA", resumeId: "resume-b" }, [resume("resume-b")]);

    expect(loadSearchPreferences("user-a", active, defaults).location).toBe("Pasadena, CA");
    expect(loadSearchPreferences("user-b", [resume("resume-b")], defaults).location).toBe("San Diego, CA");
    expect(localStorage.getItem("candid-fit-finder:search-preferences:v1:user-a")).not.toBe(localStorage.getItem("candid-fit-finder:search-preferences:v1:user-b"));
  });

  it("rejects stored résumé IDs that are not active versions returned for the owner", () => {
    const active = [resume("owned-active", { is_default: true }), resume("owned-archived", { archived_at: "2026-01-01T00:00:00Z" }), resume("owned-pending", { deletion_pending_at: "2026-01-01T00:00:00Z" })];
    const defaults = defaultSearchPreferences(profile, active);
    localStorage.setItem("candid-fit-finder:search-preferences:v1:user-a", JSON.stringify({
      searchMode: "remote", location: "Pasadena, CA", radiusMiles: 50, targetTitles: ["ML Engineer"],
      experienceLevel: "mid", resumeSelectionMode: "automatic", resumeId: "someone-elses-id",
    }));

    expect(loadSearchPreferences("user-a", active, defaults)).toEqual(expect.objectContaining({
      searchMode: "remote", location: "Pasadena, CA", radiusMiles: 50, targetTitles: ["ML Engineer"],
      experienceLevel: "mid", resumeSelectionMode: "automatic", resumeId: "owned-active",
    }));
    localStorage.setItem("candid-fit-finder:search-preferences:v1:user-a", JSON.stringify({ ...defaults, resumeId: "owned-archived" }));
    expect(loadSearchPreferences("user-a", active, defaults).resumeId).toBe("owned-active");
    localStorage.setItem("candid-fit-finder:search-preferences:v1:user-a", JSON.stringify({ ...defaults, resumeId: "owned-pending" }));
    expect(loadSearchPreferences("user-a", active, defaults).resumeId).toBe("owned-active");
  });

  it("ignores malformed storage and keeps preferences bounded", () => {
    const defaults = defaultSearchPreferences(profile, [resume("resume-a", { is_default: true })]);
    localStorage.setItem("candid-fit-finder:search-preferences:v1:user-a", "not-json");
    expect(loadSearchPreferences("user-a", [resume("resume-a", { is_default: true })], defaults)).toEqual(defaults);
    saveSearchPreferences("user-a", { ...defaults, targetTitles: ["A", "B", "C", "D"], location: "x".repeat(300) }, [resume("resume-a")]);
    const stored = JSON.parse(localStorage.getItem("candid-fit-finder:search-preferences:v1:user-a") ?? "null") as Record<string, unknown>;
    expect(stored.location).toHaveLength(200);
    expect(stored.targetTitles).toEqual(["A", "B", "C"]);
  });

  it("clears only the deleted account's browser-local preferences", () => {
    const active = [resume("resume-a")];
    const defaults = defaultSearchPreferences(profile, active);
    saveSearchPreferences("user-a", defaults, active);
    saveSearchPreferences("user-b", defaults, active);
    expect(clearSearchPreferences("user-a")).toBe(true);
    expect(localStorage.getItem("candid-fit-finder:search-preferences:v1:user-a")).toBeNull();
    expect(localStorage.getItem("candid-fit-finder:search-preferences:v1:user-b")).not.toBeNull();
  });
});
