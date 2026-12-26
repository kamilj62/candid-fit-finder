import { isRecord, isStringArray, isUuid, jsonResponse } from "../_shared/http.ts";
import { protectedEndpoint } from "../_shared/protected-endpoint.ts";
import {
  expandTitles, extractSkills, inferSeniority, inferTitles, matchesLocation, matchesSearchMode, scoreFit, workplaceFor,
  type SearchMode,
} from "./fit.ts";

const recommendationOrder = { apply: 0, maybe: 1, skip: 2 };

Deno.serve(protectedEndpoint("search-jobs", async (body, context) => {
  if (!isRecord(body)) return jsonResponse({ error: "Expected a JSON object" }, 400);
  const { resumeId } = body;
  if (resumeId != null && !isUuid(resumeId)) return jsonResponse({ error: "Invalid résumé version" }, 400);

  const paste = typeof body.resumeText === "string" ? body.resumeText : "";
  const legacy = typeof body.resume === "string" ? body.resume : "";
  const original = isUuid(resumeId) ? await context.readResume(resumeId) : (paste || legacy);
  if (original === null) return jsonResponse({ error: "Résumé version is unavailable" }, 404);
  const resume = original.trim();
  if (!resume || resume.length > 20000) {
    return jsonResponse({ error: "Provide résumé text between 1 and 20,000 characters" }, 400);
  }

  const mode = body.searchMode ?? (body.remoteOnly === true ? "remote" : "both");
  if (mode !== "remote" && mode !== "nearby" && mode !== "both") {
    return jsonResponse({ error: "Choose remote, nearby, or combined search" }, 400);
  }
  const preferredLocation = typeof body.location === "string" ? body.location.trim().slice(0, 160) : "";
  if (!preferredLocation && mode === "nearby") return jsonResponse({ error: "Enter a city or region for nearby search" }, 400);
  const location = preferredLocation || "United States";
  const selectedSeniority = body.seniority;
  if (selectedSeniority != null && selectedSeniority !== "" &&
      selectedSeniority !== "entry" && selectedSeniority !== "mid" && selectedSeniority !== "senior") {
    return jsonResponse({ error: "Choose a supported experience level" }, 400);
  }

  const appId = Deno.env.get("ADZUNA_APP_ID");
  const appKey = Deno.env.get("ADZUNA_APP_KEY");
  if (!appId || !appKey) return jsonResponse({ error: "Job discovery is not configured" }, 500);

  const seniority = selectedSeniority === "entry" || selectedSeniority === "mid" || selectedSeniority === "senior"
    ? selectedSeniority
    : inferSeniority(resume);
  const resumeSkills = extractSkills(resume);
  const explicitTitles = parseTargetTitles(body.targetTitles, body.targetJobTitles);
  const inferredTitles = explicitTitles.length ? explicitTitles : inferTitles(resumeSkills);
  const expandedTitles = expandTitles(inferredTitles);
  const locations = getSearchLocations(location, mode);
  const batches = await Promise.allSettled(expandedTitles.flatMap((title) =>
    locations.map((where) => fetchListings(title, where, appId, appKey))
  ));
  const allJobs = batches.flatMap((batch) => batch.status === "fulfilled" ? batch.value : []);
  const failedQueries = batches.filter((batch) => batch.status === "rejected").length;

  if (failedQueries === batches.length) {
    return jsonResponse({ error: "Adzuna search is temporarily unavailable" }, 502);
  }
  if (failedQueries) context.markPartial();

  const modeMatches = allJobs.filter((job) =>
    matchesSearchMode(mode, job.workplace, matchesLocation(job.location, job.area, location))
  );
  const uniqueJobs = dedupeListings(modeMatches);
  const ranked = uniqueJobs.map(({ area, ...job }) => ({
    ...job,
    ...scoreFit({
      title: job.title, description: job.description, resume, resumeSkills, targets: inferredTitles, seniority,
      workplace: job.workplace, nearby: mode !== "remote" && matchesLocation(job.location, area, location),
    }),
  })).sort((a, b) =>
    recommendationOrder[a.recommendation] - recommendationOrder[b.recommendation] || b.fitScore - a.fitScore
  ).slice(0, 20);

  const saved = ranked.length
    ? await context.rpc("record_job_search", { p_resume_id: resumeId ?? null, p_matches: ranked })
    : [];
  if (!Array.isArray(saved)) throw new Error("Invalid persistent matches");
  const persisted = new Map(saved.flatMap((row: unknown) =>
    isRecord(row) && typeof row.externalId === "string" && isUuid(row.id) &&
      (row.status === "discovered" || row.status === "saved" || row.status === "dismissed")
      ? [[row.externalId, { id: row.id, status: row.status }] as const]
      : []
  ));
  if (persisted.size !== ranked.length) throw new Error("Search results could not be fully persisted");

  return jsonResponse({
    jobs: ranked.flatMap((job) => {
      const match = persisted.get(job.externalId);
      return match && match.status !== "dismissed" ? [{ ...job, ...match }] : [];
    }),
    meta: {
      inferredTitles, expandedTitles, seniority, resumeSkills, totalFetched: allJobs.length,
      totalDeduped: uniqueJobs.length, failedQueries, totalQueries: batches.length,
    },
  });
}));

function parseTargetTitles(titles: unknown, legacy: unknown): string[] {
  const array = isStringArray(titles) ? titles : [];
  const delimited = typeof legacy === "string" ? legacy.split(",") : [];
  return [...array, ...delimited].map((title) => title.trim().slice(0, 100)).filter(Boolean).slice(0, 3);
}

function getSearchLocations(location: string, mode: SearchMode): string[] {
  if (mode === "remote") return ["remote"];
  if (mode === "both") return [...new Set([location, "remote"])];
  return [...new Set([location, location.split(",")[0].trim()])];
}

async function fetchListings(title: string, where: string, appId: string, appKey: string) {
  const url = new URL("https://api.adzuna.com/v1/api/jobs/us/search/1");
  url.search = new URLSearchParams({
    app_id: appId, app_key: appKey, what: title, where, results_per_page: "10",
    "content-type": "application/json",
  }).toString();

  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8_000) });
  if (!response.ok) {
    console.warn("Adzuna search failed:", response.status);
    throw new Error("Adzuna request failed");
  }

  const data: unknown = await response.json();
  if (!isRecord(data) || !Array.isArray(data.results)) throw new Error("Invalid Adzuna response");
  return data.results.flatMap((row: unknown) => {
    const listing = normalizeListing(row);
    return listing ? [listing] : [];
  });
}

function normalizeListing(value: unknown) {
  if (!isRecord(value)) return null;
  const id = typeof value.id === "number" && Number.isSafeInteger(value.id) ? String(value.id) : value.id;
  if (typeof id !== "string" || !id.trim() || id.length > 200) return null;

  const title = stringField(value.title, 300) || "Untitled Role";
  const company = isRecord(value.company) ? stringField(value.company.display_name, 300) : "";
  const location = isRecord(value.location) ? stringField(value.location.display_name, 300) : "";
  const area = isRecord(value.location) && isStringArray(value.location.area) ? value.location.area.slice(0, 10) : [];
  const description = stringField(value.description, 12000);
  const created = typeof value.created === "string" ? Date.parse(value.created) : NaN;
  const numeric = (field: unknown) => typeof field === "number" && Number.isFinite(field) ? field : null;
  return {
    externalId: id, title, company: company || "Unknown Company", location: location || "Unknown Location", area,
    description, url: stringField(value.redirect_url, 2000),
    salaryMin: numeric(value.salary_min), salaryMax: numeric(value.salary_max), source: "Adzuna",
    postedDate: Number.isFinite(created) ? new Date(created).toISOString() : null,
    category: isRecord(value.category) ? stringField(value.category.label, 200) || null : null,
    workplace: workplaceFor(title, location, description),
  };
}

function stringField(value: unknown, size: number) {
  return typeof value === "string" ? value.trim().slice(0, size) : "";
}

function dedupeListings<T extends { externalId: string }>(listings: T[]): T[] {
  const seen = new Set<string>();
  return listings.filter(({ externalId }) => {
    if (seen.has(externalId)) return false;
    seen.add(externalId);
    return true;
  });
}
