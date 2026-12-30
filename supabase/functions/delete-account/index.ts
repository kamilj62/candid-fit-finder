import {
  accountCors,
  type AccountRequestContext,
  authenticateAccountRequest,
  isRecentAuthentication,
  readJsonBody,
  serviceHeaders,
} from "../_shared/account-endpoint.ts";
import { jsonResponse } from "../_shared/http.ts";

const TABLE_DELETE_ORDER = [
  "application_events",
  "agent_run_jobs",
  "agent_run_results",
  "job_match_resume_scores",
  "applications",
  "job_matches",
  "agent_runs",
  "resumes",
  "candidate_profiles",
] as const;
const PAGE_SIZE = 100;
const MAX_FILES = 5000;

export async function handleDeleteAccount(req: Request): Promise<Response> {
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
    if (!isRecentAuthentication(context)) {
      return jsonResponse(
        {
          error:
            "Recent authentication is required. Sign in again before deleting your account.",
          code: "recent_authentication_required",
        },
        401,
        headers,
      );
    }
    const body = await readJsonBody(req, 2048);
    if (!body || body.confirmation !== "DELETE") {
      return jsonResponse(
        { error: "Type DELETE to confirm account removal." },
        400,
        headers,
      );
    }

    const begin = await fetch(
      `${context.supabaseUrl}/rest/v1/rpc/begin_account_deletion`,
      {
        method: "POST",
        headers: {
          ...serviceHeaders(context),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ p_user_id: context.userId }),
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!begin.ok) {
      throw new Error("Could not establish the account deletion write barrier");
    }

    const drained = await waitForAgentRuns(context);
    if (!drained) {
      return jsonResponse(
        {
          status: "pending",
          message:
            "An active agent run is finishing. Your account is protected from new writes; retry deletion after it finishes.",
        },
        202,
        headers,
      );
    }

    const files = await listOwnedObjects(context);
    for (let offset = 0; offset < files.length; offset += PAGE_SIZE) {
      const batch = files.slice(offset, offset + PAGE_SIZE);
      const removed = await fetch(
        `${context.supabaseUrl}/storage/v1/object/resumes`,
        {
          method: "DELETE",
          headers: {
            ...serviceHeaders(context),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ prefixes: batch }),
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!removed.ok) {
        throw new Error("Private résumé file removal did not complete");
      }
    }
    if ((await listOwnedObjects(context)).length !== 0) {
      throw new Error("Private résumé file removal could not be verified");
    }

    for (const table of TABLE_DELETE_ORDER) {
      await deleteOwnedRows(context, table);
    }
    await verifyOwnedRowsAbsent(context);

    const deletion = await fetch(
      `${context.supabaseUrl}/auth/v1/admin/users/${context.userId}`,
      {
        method: "DELETE",
        headers: serviceHeaders(context),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!deletion.ok && deletion.status !== 404) {
      throw new Error("Authentication account removal did not complete");
    }
    await verifyIdentityAbsent(context);
    await verifyDeletionBarrierRemoved(context);
    await verifyOwnedRowsAbsent(context);
    if ((await listOwnedObjects(context)).length !== 0) {
      throw new Error("Private résumé file removal could not be verified");
    }
    return jsonResponse({ status: "deleted" }, 200, headers);
  } catch {
    return jsonResponse(
      {
        status: "pending",
        error:
          "Deletion could not be fully verified. The account is write-locked; sign in again and retry, or contact the private-beta administrator.",
      },
      503,
      headers,
    );
  }
}

async function waitForAgentRuns(
  context: AccountRequestContext,
): Promise<boolean> {
  const deadline = Date.now() + 95_000;
  while (Date.now() < deadline) {
    const query = new URLSearchParams({
      select: "id",
      user_id: `eq.${context.userId}`,
      status: "eq.running",
      limit: "1",
    });
    const response = await fetch(
      `${context.supabaseUrl}/rest/v1/agent_runs?${query}`,
      {
        headers: serviceHeaders(context),
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!response.ok) {
      throw new Error("Active agent state could not be checked");
    }
    const rows: unknown = await response.json();
    if (!Array.isArray(rows)) throw new Error("Invalid active agent response");
    if (!rows.length) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

async function listOwnedObjects(
  context: AccountRequestContext,
): Promise<string[]> {
  const accountPrefix = context.userId;
  const objects = new Set<string>();
  const folders = [{ prefix: accountPrefix, depth: 0 }];
  while (folders.length) {
    const folder = folders.pop()!;
    if (folder.depth > 8) throw new Error("Résumé storage path is too deep");
    for (let offset = 0;; offset += PAGE_SIZE) {
      const response = await fetch(
        `${context.supabaseUrl}/storage/v1/object/list/resumes`,
        {
          method: "POST",
          headers: {
            ...serviceHeaders(context),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            prefix: folder.prefix,
            limit: PAGE_SIZE,
            offset,
          }),
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!response.ok) {
        throw new Error("Private résumé storage could not be listed");
      }
      const rows: unknown = await response.json();
      if (!Array.isArray(rows)) {
        throw new Error("Invalid private storage response");
      }
      for (const value of rows) {
        if (
          typeof value !== "object" || value === null || Array.isArray(value)
        ) throw new Error("Invalid private storage item");
        const item = value as { name?: unknown; id?: unknown };
        if (
          typeof item.name !== "string" || !item.name ||
          item.name.startsWith("/") || item.name.includes("..")
        ) {
          throw new Error("Invalid private storage path");
        }
        const path = item.name.startsWith(`${accountPrefix}/`)
          ? item.name
          : `${folder.prefix}/${item.name}`;
        if (!path.startsWith(`${accountPrefix}/`)) {
          throw new Error("Private storage ownership mismatch");
        }
        if (typeof item.id === "string") objects.add(path);
        else folders.push({ prefix: path, depth: folder.depth + 1 });
        if (objects.size + folders.length > MAX_FILES) {
          throw new Error("Private file count exceeds deletion bounds");
        }
      }
      if (rows.length < PAGE_SIZE) break;
    }
  }
  return [...objects].sort();
}

async function deleteOwnedRows(
  context: AccountRequestContext,
  table: string,
): Promise<void> {
  const query = new URLSearchParams({ user_id: `eq.${context.userId}` });
  const response = await fetch(
    `${context.supabaseUrl}/rest/v1/${table}?${query}`,
    {
      method: "DELETE",
      headers: { ...serviceHeaders(context), Prefer: "return=minimal" },
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok) {
    throw new Error("Owned database record removal did not complete");
  }
}

async function verifyOwnedRowsAbsent(
  context: AccountRequestContext,
): Promise<void> {
  for (const table of TABLE_DELETE_ORDER) {
    const query = new URLSearchParams({
      select: "user_id",
      user_id: `eq.${context.userId}`,
      limit: "1",
    });
    const response = await fetch(
      `${context.supabaseUrl}/rest/v1/${table}?${query}`,
      {
        headers: serviceHeaders(context),
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!response.ok) {
      throw new Error("Database deletion could not be verified");
    }
    const rows: unknown = await response.json();
    if (!Array.isArray(rows) || rows.length) {
      throw new Error("Owned database records remain");
    }
  }
}

async function verifyIdentityAbsent(
  context: AccountRequestContext,
): Promise<void> {
  const response = await fetch(
    `${context.supabaseUrl}/auth/v1/admin/users/${context.userId}`,
    {
      headers: serviceHeaders(context),
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    },
  );
  if (response.status !== 404) {
    throw new Error("Authentication deletion could not be verified");
  }
}

async function verifyDeletionBarrierRemoved(
  context: AccountRequestContext,
): Promise<void> {
  const response = await fetch(
    `${context.supabaseUrl}/rest/v1/rpc/account_deletion_verified`,
    {
      method: "POST",
      headers: {
        ...serviceHeaders(context),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_user_id: context.userId }),
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    },
  );
  if (!response.ok || (await response.json()) !== true) {
    throw new Error("Deletion barrier could not be verified");
  }
}

function withHeaders(response: Response, headers: Headers): Response {
  headers.forEach((value, key) => response.headers.set(key, value));
  return response;
}

Deno.serve(handleDeleteAccount);
