export type ImportRecordKind = "education" | "employment" | "certification" | "project";
export type ImportRecord = Record<string, unknown>;
export type ImportDuplicate = { index: number; record: ImportRecord; score: number };
export type ExistingProfileDuplicate = { kind: ImportRecordKind; firstIndex: number; secondIndex: number; first: ImportRecord; second: ImportRecord; score: number };

function text(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").trim();
}

function words(value: unknown): string[] {
  let source = text(value).toLocaleLowerCase();
  const aliases: Array<[RegExp, string]> = [
    [/\bb\s*\.?\s*s\s*\.?\b/g, " bachelor science "],
    [/\bb\s*\.?\s*a\s*\.?\b/g, " bachelor arts "],
    [/\bm\s*\.?\s*s\s*\.?\b/g, " master science "],
    [/\bm\s*\.?\s*a\s*\.?\b/g, " master arts "],
    [/\ba\s*\.?\s*a\s*\.?\b/g, " associate arts "],
    [/\bp\s*\.?\s*h\s*\.?\s*d\s*\.?\b/g, " phd "],
  ];
  for (const [pattern, replacement] of aliases) source = source.replace(pattern, replacement);
  source = source.replace(/\b(?:univ)\b/g, "university")
    .replace(/\b(?:inst)\b/g, "institute")
    .replace(/\b(?:tech)\b/g, "technology")
    .replace(/\b(?:coll)\b/g, "college")
    .replace(/\b(?:bachelors)\b/g, "bachelor")
    .replace(/\b(?:masters)\b/g, "master")
    .replace(/\b(?:associates)\b/g, "associate")
    .replace(/\b(?:inc|incorporated|llc|ltd|limited|corp|corporation|company|co)\b/g, " ")
    .replace(/\b(?:degree|program|major|the|of|in|at|for)\b/g, " ");
  return source.match(/[a-z0-9]+/g) ?? [];
}

function similarity(left: unknown, right: unknown): number {
  const a = new Set(words(left));
  const b = new Set(words(right));
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const item of a) if (b.has(item)) intersection++;
  return intersection / new Set([...a, ...b]).size;
}

function partialWordMatch(left: unknown, right: unknown): boolean {
  const a = new Set(words(left));
  const b = new Set(words(right));
  return a.size > 0 && b.size > 0 && ([...a].every((token) => b.has(token)) || [...b].every((token) => a.has(token)));
}

function educationProgramMatch(left: unknown, right: unknown): boolean {
  return similarity(left, right) >= 0.75 || partialWordMatch(left, right);
}

function institutionSimilarity(left: unknown, right: unknown): number {
  const a = [...new Set(words(left))];
  const b = [...new Set(words(right))];
  if (!a.length || !b.length) return 0;
  const remaining = new Set(b);
  let matches = 0;
  for (const token of a.sort((first, second) => second.length - first.length)) {
    const matched = [...remaining].find((candidate) => candidate === token ||
      Math.min(candidate.length, token.length) >= 4 && (candidate.startsWith(token) || token.startsWith(candidate)));
    if (matched) { matches++; remaining.delete(matched); }
  }
  return matches / (a.length + b.length - matches);
}

function initials(value: unknown): string {
  return words(value).map((item) => item[0]).join("");
}

function institutionMatch(left: unknown, right: unknown): boolean {
  const leftRaw = text(left);
  const rightRaw = text(right);
  if (!leftRaw || !rightRaw) return false;
  if (institutionSimilarity(leftRaw, rightRaw) >= 0.78) return true;
  const leftTokens = leftRaw.match(/[A-Za-z0-9]+/g) ?? [];
  const rightTokens = rightRaw.match(/[A-Za-z0-9]+/g) ?? [];
  const acronymToken = (tokens: string[]) => tokens.find((item) => /^[A-Z0-9]{2,7}$/.test(item));
  const leftAcronym = acronymToken(leftTokens);
  const rightAcronym = acronymToken(rightTokens);
  return Boolean(leftAcronym && initials(rightRaw).startsWith(leftAcronym.toLocaleLowerCase()) ||
    rightAcronym && initials(leftRaw).startsWith(rightAcronym.toLocaleLowerCase()));
}

function degreeMarker(value: unknown): string {
  const tokens = words(value);
  const pair = tokens.find((_, index) => tokens[index + 1] === "science" || tokens[index + 1] === "arts");
  if (pair === "bachelor" || pair === "master" || pair === "associate") return `${pair}-${tokens[tokens.indexOf(pair) + 1]}`;
  return tokens.includes("phd") ? "phd" : "";
}

function value(record: ImportRecord, ...keys: string[]): unknown {
  for (const key of keys) if (!isMissingImportValue(record[key])) return record[key];
  return "";
}

export function isMissingImportValue(input: unknown): boolean {
  if (input === null || input === undefined) return true;
  if (Array.isArray(input)) return input.length === 0 || input.every(isMissingImportValue);
  if (typeof input !== "string") return false;
  const normalized = text(input).toLocaleLowerCase().replace(/[_-]+/g, " ").replace(/[^a-z0-9 ]/g, " ").trim().replace(/\s+/g, " ");
  return normalized === "" || ["unknown", "unspecified", "not stated", "not specified", "none", "n a", "na", "not applicable"].includes(normalized);
}

function duplicateScore(kind: ImportRecordKind, candidate: ImportRecord, existing: ImportRecord): number | null {
  if (kind === "education") {
    const institution = similarity(value(candidate, "institution", "organization"), value(existing, "institution", "organization"));
    if (!institutionMatch(value(candidate, "institution", "organization"), value(existing, "institution", "organization"))) return null;
    const candidateLevel = text(value(candidate, "degree_level", "degreeLevel"));
    const existingLevel = text(value(existing, "degree_level", "degreeLevel"));
    if (!isMissingImportValue(candidateLevel) && !isMissingImportValue(existingLevel) && candidateLevel !== existingLevel) return null;
    const candidateType = text(value(candidate, "credential_type", "credentialType"));
    const existingType = text(value(existing, "credential_type", "credentialType"));
    if (!isMissingImportValue(candidateType) && !isMissingImportValue(existingType) && candidateType !== existingType) return null;
    const candidateMarker = degreeMarker(value(candidate, "program", "title"));
    const existingMarker = degreeMarker(value(existing, "program", "title"));
    if (candidateMarker && existingMarker && candidateMarker !== existingMarker) return null;
    const candidateField = value(candidate, "field_of_study", "fieldOfStudy");
    const existingField = value(existing, "field_of_study", "fieldOfStudy");
    const field = similarity(candidateField, existingField);
    if (!isMissingImportValue(candidateField) && !isMissingImportValue(existingField) && field < 0.65) return null;
    const candidateProgram = value(candidate, "program", "title");
    const existingProgram = value(existing, "program", "title");
    const program = similarity(candidateProgram, existingProgram);
    const partial = partialWordMatch(candidateProgram, existingProgram);
    return program >= 0.52 || partial
      ? institution * 0.25 + Math.max(program, field) * 0.75 : null;
  }
  if (kind === "employment") {
    const organizationA = value(candidate, "employer", "organization");
    const organizationB = value(existing, "employer", "organization");
    const titleA = value(candidate, "title");
    const titleB = value(existing, "title");
    if (!institutionMatch(organizationA, organizationB)) return null;
    const typeA = text(value(candidate, "experience_type", "experienceType"));
    const typeB = text(value(existing, "experience_type", "experienceType"));
    if (!isMissingImportValue(typeA) && !isMissingImportValue(typeB) && typeA !== typeB) return null;
    const startA = dateOrdinal(value(candidate, "start"));
    const endA = dateOrdinal(value(candidate, "end"));
    const startB = dateOrdinal(value(existing, "start"));
    const endB = dateOrdinal(value(existing, "end"));
    if (startA !== null && endA !== null && startB !== null && endB !== null && (endA < startB || endB < startA)) return null;
    const title = similarity(titleA, titleB);
    return title >= 0.58 ? 0.25 + title * 0.75 : null;
  }
  if (kind === "certification") {
    const issuerA = value(candidate, "issuer");
    const issuerB = value(existing, "issuer");
    if (!isMissingImportValue(issuerA) && !isMissingImportValue(issuerB) && !institutionMatch(issuerA, issuerB)) return null;
    const name = similarity(value(candidate, "name"), value(existing, "name"));
    return name >= 0.62 ? name : null;
  }
  const urlA = text(value(candidate, "url")).replace(/\/$/, "").toLocaleLowerCase();
  const urlB = text(value(existing, "url")).replace(/\/$/, "").toLocaleLowerCase();
  if (urlA && urlB && urlA === urlB) return 1;
  const name = similarity(value(candidate, "name"), value(existing, "name"));
  return name >= 0.55 ? name : null;
}

export function findImportDuplicate(kind: ImportRecordKind, candidate: ImportRecord, existing: ImportRecord[]): ImportDuplicate | null {
  let best: ImportDuplicate | null = null;
  existing.forEach((record, index) => {
    const score = duplicateScore(kind, candidate, record);
    if (score !== null && (!best || score > best.score)) best = { index, record, score };
  });
  return best;
}

export function findExistingProfileDuplicates(profile: Record<string, unknown> | null | undefined): ExistingProfileDuplicate[] {
  if (!profile) return [];
  const result: ExistingProfileDuplicate[] = [];
  for (const kind of ["education", "employment", "certification", "project"] as const) {
    const key = kind === "certification" ? "certifications" : kind === "project" ? "projects" : kind;
    const entries = Array.isArray(profile[key]) ? profile[key]!.flatMap((item: unknown) => item && typeof item === "object" && !Array.isArray(item) ? [item as ImportRecord] : []) : [];
    const covered = new Set<number>();
    for (let left = 0; left < entries.length; left++) {
      if (covered.has(left)) continue;
      covered.add(left);
      for (let right = left + 1; right < entries.length; right++) {
        if (covered.has(right)) continue;
        const score = duplicateScore(kind, entries[left], entries[right]);
        if (score !== null) {
          covered.add(right);
          result.push({ kind, firstIndex: left, secondIndex: right, first: entries[left], second: entries[right], score });
        }
      }
    }
  }
  return result;
}

export function importRecordValues(kind: ImportRecordKind, record: ImportRecord): Record<string, string> {
  const strings = (input: unknown) => Array.isArray(input) ? input.filter((item): item is string => typeof item === "string").join(", ") : typeof input === "string" ? input : "";
  if (kind === "education") return {
    institution: String(value(record, "institution", "organization") || ""),
    program: String(value(record, "program", "title") || ""),
    start: String(value(record, "start") || ""), end: String(value(record, "end") || ""),
    date_text: String(value(record, "date_text", "dateText") || ""),
    credential_type: String(value(record, "credential_type", "credentialType") || "unknown"),
    completion_status: String(value(record, "completion_status", "completionStatus") || "not_stated"),
    degree_level: String(value(record, "degree_level", "degreeLevel") || "unknown"),
    field_of_study: String(value(record, "field_of_study", "fieldOfStudy") || ""),
    enrollment_status: String(value(record, "enrollment_status", "enrollmentStatus") || "unknown"),
    graduation_date: String(value(record, "graduation_date", "graduationDate") || ""),
  };
  if (kind === "employment") return {
    employer: String(value(record, "employer", "organization") || ""), title: String(value(record, "title") || ""),
    start: String(value(record, "start") || ""), end: String(value(record, "end") || ""),
    summary: String(value(record, "summary") || ""), experience_type: String(value(record, "experience_type", "experienceType") || "unknown"),
    technologies: strings(value(record, "technologies")),
  };
  if (kind === "certification") return { name: String(value(record, "name") || ""), issuer: String(value(record, "issuer") || ""), date: String(value(record, "date") || "") };
  return {
    name: String(value(record, "name") || ""), description: String(value(record, "description") || ""),
    technologies: strings(value(record, "technologies")), capabilities: strings(value(record, "capabilities")),
    url: String(value(record, "url") || ""), kind: String(value(record, "kind") || "unknown"),
  };
}

const dateKeys = new Set(["start", "end", "date", "date_text", "graduation_date"]);
function dateParts(value: string): { year: string; month?: string; day?: string } | null {
  const named = value.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+((?:19|20)\d{2})\b/i);
  if (named) {
    const month = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].findIndex((prefix) => named[1].toLocaleLowerCase().startsWith(prefix)) + 1;
    return { year: named[2], month: String(month).padStart(2, "0") };
  }
  const iso = value.match(/\b((?:19|20)\d{2})(?:-(\d{1,2})(?:-(\d{1,2}))?)?\b/);
  if (iso) return { year: iso[1], ...(iso[2] ? { month: iso[2].padStart(2, "0") } : {}), ...(iso[3] ? { day: iso[3].padStart(2, "0") } : {}) };
  return null;
}
function datePrecision(value: string): number {
  const parts = dateParts(value);
  return parts ? parts.day ? 3 : parts.month ? 2 : 1 : 0;
}
function dateOrdinal(value: unknown): number | null {
  const parts = dateParts(String(value ?? ""));
  if (!parts) return null;
  return Number(parts.year) * 12 + (parts.month ? Number(parts.month) : 6) - 1;
}
function dateSamePeriod(left: string, right: string): boolean {
  const a = dateParts(left);
  const b = dateParts(right);
  if (a && b) return a.year === b.year && (!a.month || !b.month || a.month === b.month) && (!a.day || !b.day || a.day === b.day);
  return words(left).join(" ") === words(right).join(" ");
}

export function conflictingImportFields(kind: ImportRecordKind, existing: ImportRecord, incoming: Record<string, string>): string[] {
  const values = importRecordValues(kind, existing);
  const equivalent = (key: string, left: string, right: string): boolean => {
    if (dateKeys.has(key)) return dateSamePeriod(left, right);
    if ((kind === "education" && key === "institution") || (kind === "employment" && key === "employer") || (kind === "certification" && key === "issuer")) return institutionMatch(left, right);
    if (kind === "education" && key === "program") return educationProgramMatch(left, right);
    if ((kind === "employment" && key === "title") || (kind === "certification" && key === "name") || (kind === "project" && key === "name")) return similarity(left, right) >= 0.75;
    return words(left).join(" ") === words(right).join(" ");
  };
  return Object.keys(incoming).filter((key) => !isMissingImportValue(values[key]) && !isMissingImportValue(incoming[key]) && !equivalent(key, values[key], incoming[key]));
}

export function reviewImportFields(kind: ImportRecordKind, existing: ImportRecord, incoming: Record<string, string>): Array<{ key: string; kind: "missing" | "conflict" | "refinement"; existing: string; incoming: string }> {
  const values = importRecordValues(kind, existing);
  const conflicts = new Set(conflictingImportFields(kind, existing, incoming));
  return Object.keys(incoming).flatMap<{ key: string; kind: "missing" | "conflict" | "refinement"; existing: string; incoming: string }>((key) => {
    if (isMissingImportValue(incoming[key])) return [];
    if (isMissingImportValue(values[key])) return [{ key, kind: "missing" as const, existing: values[key] ?? "", incoming: incoming[key] }];
    if (conflicts.has(key)) return [{ key, kind: "conflict" as const, existing: values[key], incoming: incoming[key] }];
    if (dateKeys.has(key) && dateSamePeriod(values[key], incoming[key]) && datePrecision(incoming[key]) > datePrecision(values[key])) return [{ key, kind: "refinement" as const, existing: values[key], incoming: incoming[key] }];
    return [];
  });
}

export function confirmedRecordsEquivalent(kind: ImportRecordKind, left: ImportRecord, right: ImportRecord): boolean {
  const a = importRecordValues(kind, left);
  const b = importRecordValues(kind, right);
  return conflictingImportFields(kind, left, b).length === 0 && conflictingImportFields(kind, right, a).length === 0;
}

export function mergeImportedRecord(
  existing: ImportRecord,
  incoming: ImportRecord,
  options: { confirmed: boolean; choices?: Record<string, "existing" | "import">; confirmImported?: boolean },
): ImportRecord {
  const merged: ImportRecord = { ...existing };
  const ignored = new Set(["verified", "confirmation_status", "source"]);
  for (const [key, next] of Object.entries(incoming)) {
    if (ignored.has(key) || next === null || next === undefined || next === "") continue;
    const prior = merged[key];
    if (options.confirmed && key !== "evidence" && !options.confirmImported) continue;
    if (isMissingImportValue(prior)) {
      if (options.choices?.[key] === "import" && (!options.confirmed || options.confirmImported)) merged[key] = next;
      continue;
    }
    if (Array.isArray(prior) && Array.isArray(next)) {
      if (options.choices?.[key] === "import" && (!options.confirmed || options.confirmImported)) merged[key] = [...new Set(next)];
      continue;
    }
    if (dateKeys.has(key) && typeof prior === "string" && typeof next === "string") {
      if (dateSamePeriod(prior, next)) {
        if (options.choices?.[key] === "import" && datePrecision(next) > datePrecision(prior) && (!options.confirmed || options.confirmImported)) merged[key] = next;
      } else if (options.choices?.[key] === "import" && (!options.confirmed || options.confirmImported)) merged[key] = next;
      continue;
    }
    const priorText = words(prior).join(" ");
    const nextText = words(next).join(" ");
    if (priorText === nextText) continue;
    if (options.choices?.[key] === "import" && (!options.confirmed || options.confirmImported)) merged[key] = next;
  }
  if (typeof existing.evidence === "string" && typeof incoming.evidence === "string" && incoming.evidence.trim() && !existing.evidence.includes(incoming.evidence.trim())) {
    merged.evidence = [existing.evidence, incoming.evidence.trim()].filter(Boolean).join(" | ").slice(0, 1000);
  }
  if (options.confirmed) {
    merged.verified = existing.verified === true;
    merged.confirmation_status = existing.confirmation_status ?? (existing.verified === true ? "confirmed" : "unconfirmed");
  } else {
    merged.verified = existing.verified === true;
    merged.confirmation_status = existing.confirmation_status ?? (existing.verified === true ? "confirmed" : "unconfirmed");
  }
  return merged;
}

export function mergeReviewedDuplicates(
  kind: ImportRecordKind,
  records: ImportRecord[],
  decisions: Record<string, { merge: boolean; choices?: Record<string, "existing" | "import">; confirmImported?: boolean }>,
): ImportRecord[] {
  const output = records.map((record) => ({ ...record }));
  const dropped = new Set<number>();
  const redirected = new Map<number, number>();
  const resolve = (index: number): number => {
    const next = redirected.get(index);
    return next === undefined ? index : resolve(next);
  };
  for (const duplicate of findExistingProfileDuplicates({ [kind]: output }).filter((item) => item.kind === kind)) {
    const key = `${kind}:${duplicate.firstIndex}:${duplicate.secondIndex}`;
    const decision = decisions[key];
    if (!decision?.merge) continue;
    const firstIndex = resolve(duplicate.firstIndex);
    const secondIndex = resolve(duplicate.secondIndex);
    if (firstIndex === secondIndex) continue;
    const first = output[firstIndex];
    const second = output[secondIndex];
    if (!first || !second) continue;
    const firstConfirmed = first.confirmation_status === "confirmed" || first.verified === true;
    const secondConfirmed = second.confirmation_status === "confirmed" || second.verified === true;
    const keeperIndex = secondConfirmed && !firstConfirmed ? secondIndex : firstIndex;
    const discardedIndex = keeperIndex === firstIndex ? secondIndex : firstIndex;
    const keeper = output[keeperIndex];
    const discarded = output[discardedIndex];
    if (!keeper || !discarded) continue;
    const orientedChoices = Object.fromEntries(Object.entries(decision.choices ?? {}).map(([field, choice]) => {
      const selectedIndex = choice === "import" ? duplicate.secondIndex : duplicate.firstIndex;
      return [field, selectedIndex === keeperIndex ? "existing" : "import"];
    })) as Record<string, "existing" | "import">;
    output[keeperIndex] = mergeImportedRecord(keeper, discarded, {
      confirmed: firstConfirmed || secondConfirmed,
      choices: orientedChoices,
      confirmImported: decision.confirmImported,
    });
    dropped.add(discardedIndex);
    redirected.set(discardedIndex, keeperIndex);
  }
  return output.filter((_, index) => !dropped.has(index));
}
