import {
  accountCors,
  type AccountRequestContext,
  authenticateAccountRequest,
  bearerHeaders,
} from "../_shared/account-endpoint.ts";
import { jsonResponse } from "../_shared/http.ts";

const MAX_ROWS_PER_TABLE = 10_000;
const MAX_RECORD_BYTES = 6 * 1024 * 1024;
const PAGE_SIZE = 250;
const MAX_FILE_BYTES = 24 * 1024 * 1024;
const MAX_FILES = 250;
const TABLES = {
  candidate_profiles:
    "user_id,full_name,contact_email,phone,education,employment,technical_skills,portfolio_url,github_url,linkedin_url,preferred_titles,experience_level,preferred_location,search_mode,minimum_salary,maximum_salary,salary_currency,work_authorization,max_commute_minutes,certifications,projects,eligibility,created_at,updated_at",
  resumes:
    "id,user_id,series_id,version,label,category,resume_text,object_path,original_filename,created_at,updated_at,is_default,archived_at,deletion_pending_at",
  job_matches:
    "user_id,job_id,resume_id,status,fit_score,original_fit_score,eligibility_penalty,recommended_resume_id,resume_override_id,resume_selection_mode,created_at,updated_at",
  job_match_resume_scores:
    "user_id,job_id,resume_id,fit_score,original_fit_score,eligibility_penalty,recommendation,created_at,updated_at",
  applications:
    "id,user_id,job_id,resume_id,status,draft_resume,draft_cover_letter,draft_version,revision,approved_at,approved_resume_id,approved_draft_version,submitted_at,created_at,updated_at,job_title_snapshot,company_snapshot,source_attribution_snapshot,application_url_snapshot",
  application_events:
    "id,user_id,application_id,kind,from_status,to_status,revision,details,created_at",
  agent_runs: "id,user_id,operation,status,created_at,completed_at",
  agent_run_results: "run_id,user_id,resume_id,status,created_at",
  agent_run_jobs:
    "user_id,run_id,job_id,rank,resume_id,recommended_resume_id,draft_resume,draft_cover_letter,created_at,provider_listing_redacted_at,job_title_snapshot,company_snapshot,source_attribution_snapshot,application_url_snapshot",
} as const;

type StorageEntry = { name: string; id?: string | null; metadata?: unknown };

export async function handleExportAccountData(req: Request): Promise<Response> {
  const headers = accountCors(req);
  if (!headers) {
    return jsonResponse({ error: "Origin is not allowed" }, 403, {
      "Cache-Control": "no-store",
      Vary: "Origin",
    });
  }
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers });
  }
  if (req.method !== "POST") {
    headers.set("Allow", "POST, OPTIONS");
    return jsonResponse({ error: "Method not allowed" }, 405, headers);
  }
  try {
    const context = await authenticateAccountRequest(req);
    if (context instanceof Response) return withHeaders(context, headers);
    const payload = await buildExport(context);
    const text = JSON.stringify(payload);
    if (new TextEncoder().encode(text).byteLength > 40 * 1024 * 1024) {
      return jsonResponse(
        {
          error:
            "Export exceeds the safe download limit. Download original résumé files individually, then contact support for a complete records export.",
        },
        413,
        headers,
      );
    }
    headers.set("Content-Type", "application/json; charset=utf-8");
    headers.set(
      "Content-Disposition",
      `attachment; filename="candidate-fit-finder-export-${context.userId}.json"`,
    );
    return new Response(text, { status: 200, headers });
  } catch {
    return jsonResponse(
      {
        error:
          "Account export could not be completed. No partial export was returned; please retry.",
      },
      503,
      headers,
    );
  }
}

async function buildExport(context: AccountRequestContext) {
  const tables: Record<string, unknown[]> = {};
  let recordBytes = 0;
  for (const [table, columns] of Object.entries(TABLES)) {
    const result = await readOwnedRows(
      context,
      table,
      columns,
      MAX_RECORD_BYTES - recordBytes,
    );
    tables[table] = result.rows;
    recordBytes += result.bytes;
  }
  const objects = await listOwnedObjects(context, context.userId);
  if (objects.length > MAX_FILES) {
    throw new Error("Too many files for one export");
  }
  let totalBytes = 0;
  const files: Array<
    {
      path: string;
      originalFilename: string | null;
      contentType: string;
      size: number;
      contentBase64: string;
    }
  > = [];
  const resumes = tables.resumes as Array<Record<string, unknown>>;
  const labels = new Map(
    resumes.filter((row) => typeof row.object_path === "string")
      .map((
        row,
      ) => [
        row.object_path as string,
        typeof row.original_filename === "string"
          ? row.original_filename
          : null,
      ]),
  );
  for (const objectPath of objects) {
    const file = await downloadOwnedObject(context, objectPath);
    totalBytes += file.bytes.byteLength;
    if (totalBytes > MAX_FILE_BYTES) {
      throw new Error("Résumé originals exceed the safe export size limit");
    }
    files.push({
      path: objectPath,
      originalFilename: labels.get(objectPath) ??
        objectPath.split("/").at(-1) ?? null,
      contentType: file.contentType,
      size: file.bytes.byteLength,
      contentBase64: encodeBase64(file.bytes),
    });
  }
  return {
    format: "candidate-fit-finder-account-export",
    version: 1,
    exportedAt: new Date().toISOString(),
    account: { id: context.userId, email: context.email },
    records: tables,
    résuméFiles: files,
    exclusions: [
      "Shared job listings and provider caches are not included.",
      "Provider-derived match explanations, requirement excerpts, raw agent prompts, and raw agent events are omitted to avoid exporting restricted listing content.",
      "Private application history includes only the existing permitted Himalayas history snapshots.",
    ],
  };
}

async function readOwnedRows(
  context: AccountRequestContext,
  table: string,
  columns: string,
  remainingBytes: number,
): Promise<{ rows: unknown[]; bytes: number }> {
  const rows: unknown[] = [];
  let bytes = 0;
  for (let offset = 0;; offset += PAGE_SIZE) {
    if (offset >= MAX_ROWS_PER_TABLE) {
      throw new Error("Export record limit exceeded");
    }
    const query = new URLSearchParams({
      select: columns,
      user_id: `eq.${context.userId}`,
      limit: String(PAGE_SIZE),
      offset: String(offset),
    });
    const response = await fetch(
      `${context.supabaseUrl}/rest/v1/${table}?${query}`,
      {
        headers: bearerHeaders(context),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) throw new Error("Owner-scoped account query failed");
    const page: unknown = await response.json();
    if (!Array.isArray(page)) throw new Error("Invalid account query response");
    bytes += new TextEncoder().encode(JSON.stringify(page)).byteLength;
    if (bytes > remainingBytes) {
      throw new Error(
        "Private account records exceed the safe export size limit",
      );
    }
    rows.push(...page);
    if (page.length < PAGE_SIZE) return { rows, bytes };
  }
}

async function listOwnedObjects(
  context: AccountRequestContext,
  accountId: string,
): Promise<string[]> {
  const found = new Set<string>();
  const pending = [{ prefix: accountId, depth: 0 }];
  while (pending.length) {
    const current = pending.pop()!;
    if (current.depth > 8) throw new Error("Résumé storage path is too deep");
    for (let offset = 0;; offset += 100) {
      const response = await fetch(
        `${context.supabaseUrl}/storage/v1/object/list/resumes`,
        {
          method: "POST",
          headers: {
            ...bearerHeaders(context),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            prefix: current.prefix,
            limit: 100,
            offset,
            sortBy: { column: "name", order: "asc" },
          }),
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (!response.ok) throw new Error("Could not list private résumé files");
      const page: unknown = await response.json();
      if (!Array.isArray(page)) throw new Error("Invalid private file listing");
      for (const raw of page) {
        if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
          throw new Error("Invalid private file metadata");
        }
        const item = raw as StorageEntry;
        if (
          typeof item.name !== "string" || !item.name ||
          item.name.includes("..") || item.name.startsWith("/")
        ) {
          throw new Error("Invalid private file path");
        }
        const path = item.name.startsWith(`${accountId}/`)
          ? item.name
          : `${current.prefix}/${item.name}`;
        if (path !== accountId && !path.startsWith(`${accountId}/`)) {
          throw new Error("Private file owner mismatch");
        }
        if (typeof item.id === "string") found.add(path);
        else pending.push({ prefix: path, depth: current.depth + 1 });
        if (found.size + pending.length > MAX_FILES) {
          throw new Error("Private file count exceeds the export limit");
        }
      }
      if (page.length < 100) break;
    }
  }
  return [...found].sort();
}

async function downloadOwnedObject(
  context: AccountRequestContext,
  objectPath: string,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const prefix = `${context.userId}/`;
  if (!objectPath.startsWith(prefix) || objectPath.length > 1024) {
    throw new Error("Résumé file owner mismatch");
  }
  const encodedPath = objectPath.split("/").map(encodeURIComponent).join("/");
  const response = await fetch(
    `${context.supabaseUrl}/storage/v1/object/resumes/${encodedPath}`,
    {
      headers: bearerHeaders(context),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok) throw new Error("Could not download a private résumé file");
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    bytes,
    contentType: response.headers.get("content-type") ??
      "application/octet-stream",
  };
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, Math.min(bytes.length, offset + chunk)),
    );
  }
  return btoa(binary);
}

function withHeaders(response: Response, headers: Headers): Response {
  headers.forEach((value, key) => response.headers.set(key, value));
  return response;
}

Deno.serve(handleExportAccountData);
