// @vitest-environment node

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (request: Request) => Promise<Response>;
const serve = vi.fn<(handler: Handler) => void>();
const fetchMock = vi.fn<typeof fetch>();
const userId = "81639c92-e478-48b8-9db5-8c6492793030";
const resumeId = "81639c92-e478-48b8-9db5-8c6492793031";
const jwt = makeJwt(Math.floor(Date.now() / 1000));
const env = new Map<string, string>();
let exportHandler: Handler;
let deleteHandler: Handler;
let failStorageDelete = false;
let identityDeleted = false;
let includeRunningAgent = false;
let reportDeletionVerified = true;
let requests: Array<{ path: string; method: string; query: URLSearchParams; headers: Headers }>;
let deletedTables: Set<string>;

function makeJwt(authTime: number): string {
  const payload = btoa(JSON.stringify({ auth_time: authTime })).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `header.${payload}.signature`;
}

async function capture(load: () => Promise<unknown>): Promise<Handler> {
  serve.mockClear();
  await load();
  const handler = serve.mock.lastCall?.[0];
  if (!handler) throw new Error("Expected account function to register a request handler");
  return handler;
}

beforeAll(async () => {
  vi.stubGlobal("Deno", { serve, env: { get: (name: string) => env.get(name) } });
  vi.stubGlobal("fetch", fetchMock);
  exportHandler = await capture(() => import("../supabase/functions/export-account-data/index.ts"));
  deleteHandler = await capture(() => import("../supabase/functions/delete-account/index.ts"));
});

beforeEach(() => {
  env.clear();
  env.set("SUPABASE_URL", "https://db.example.test");
  env.set("SUPABASE_PUBLISHABLE_KEY", "fixture-public-key");
  env.set("SUPABASE_SERVICE_ROLE_KEY", "fixture-service-key");
  failStorageDelete = false;
  identityDeleted = false;
  includeRunningAgent = false;
  reportDeletionVerified = true;
  requests = [];
  deletedTables = new Set();
  fetchMock.mockReset().mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    requests.push({ path: url.pathname, method, query: url.searchParams, headers });
    expect(init?.redirect).toBe("error");
    if (url.pathname === "/auth/v1/user") {
      expect(headers.get("authorization")).toMatch(/^Bearer /);
      return Response.json(identityDeleted ? { message: "not found" } : { id: userId, email: "synthetic@example.test", role: "authenticated" }, { status: identityDeleted ? 404 : 200 });
    }
    if (url.pathname === "/rest/v1/candidate_profiles" && method === "GET") {
      expect(url.searchParams.get("user_id")).toBe(`eq.${userId}`);
      expect(url.searchParams.get("select")).not.toBe("*");
      return Response.json(deletedTables.has("candidate_profiles") ? [] : [{ user_id: userId, full_name: "Synthetic Account", contact_email: "synthetic@example.test" }]);
    }
    if (url.pathname === "/rest/v1/resumes" && method === "GET") {
      expect(url.searchParams.get("user_id")).toBe(`eq.${userId}`);
      expect(url.searchParams.get("select")).not.toContain("provider_secret");
      return Response.json(deletedTables.has("resumes") ? [] : [{ id: resumeId, user_id: userId, label: "Synthetic", resume_text: "Synthetic user evidence" }]);
    }
    if (url.pathname === "/storage/v1/object/list/resumes") {
      const body = JSON.parse(String(init?.body)) as { prefix: string };
      expect(body.prefix).toBe(userId);
      return Response.json(identityDeleted || storageRemoved ? [] : [{ name: "synthetic.txt", id: "storage-object-id", metadata: { size: 12 } }]);
    }
    if (url.pathname === "/storage/v1/object/resumes/" + userId + "/synthetic.txt") {
      expect(headers.get("authorization")).toContain("Bearer ");
      return new Response("Synthetic original résumé", { headers: { "Content-Type": "text/plain" } });
    }
    if (url.pathname === "/rest/v1/rpc/begin_account_deletion") return Response.json({ status: "pending" });
    if (url.pathname === "/rest/v1/rpc/account_deletion_verified") return Response.json(reportDeletionVerified);
    if (url.pathname === "/rest/v1/agent_runs" && method === "GET") return Response.json(includeRunningAgent ? [{ id: "running" }] : []);
    if (url.pathname === "/storage/v1/object/resumes" && method === "DELETE") {
      expect(headers.get("apikey")).toBe("fixture-service-key");
      if (failStorageDelete) return Response.json({ error: "synthetic storage failure" }, { status: 503 });
      storageRemoved = true;
      return new Response(null, { status: 200 });
    }
    if (url.pathname.startsWith("/rest/v1/") && method === "DELETE") {
      expect(url.searchParams.get("user_id")).toBe(`eq.${userId}`);
      expect(headers.get("apikey")).toBe("fixture-service-key");
      deletedTables.add(url.pathname.slice("/rest/v1/".length));
      return new Response(null, { status: 204 });
    }
    if (url.pathname.startsWith("/rest/v1/") && url.pathname !== "/rest/v1/agent_runs") {
      expect(url.searchParams.get("user_id")).toBe(`eq.${userId}`);
      return Response.json([]);
    }
    if (url.pathname === `/auth/v1/admin/users/${userId}` && method === "DELETE") {
      identityDeleted = true;
      return Response.json({ id: userId });
    }
    if (url.pathname === `/auth/v1/admin/users/${userId}` && method === "GET") {
      return new Response(null, { status: identityDeleted ? 404 : 200 });
    }
    throw new Error(`Unexpected synthetic account request: ${method} ${url.pathname}`);
  });
  storageRemoved = false;
});

let storageRemoved = false;

afterEach(() => vi.restoreAllMocks());
afterAll(() => vi.unstubAllGlobals());

function request(handler: Handler, body: unknown, token = jwt): Promise<Response> {
  return handler(new Request("https://edge.example.test", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
}

describe("personal account lifecycle endpoints", () => {
  it("exports only owner-filtered records and does not request shared listings or provider metadata", async () => {
    const response = await request(exportHandler, {});
    expect(response.status, JSON.stringify(requests.map(({ method, path }) => `${method} ${path}`))).toBe(200);
    const exported = await response.json();
    expect(exported.account.id).toBe(userId);
    expect(exported.records.candidate_profiles).toEqual([{ user_id: userId, full_name: "Synthetic Account", contact_email: "synthetic@example.test" }]);
    expect(exported.records.resumes[0]).not.toHaveProperty("provider_secret");
    expect(exported.résuméFiles).toHaveLength(1);
    expect(exported.résuméFiles[0].contentType).toBe("text/plain");
    expect(requests.some(({ path }) => path === "/rest/v1/jobs")).toBe(false);
    for (const query of requests.filter(({ path }) => path.startsWith("/rest/v1/") && !path.includes("/rpc/"))) {
      expect(query.query.get("user_id")).toBe(`eq.${userId}`);
    }
  });

  it("does not return a partial export when an owner-scoped record query fails", async () => {
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).includes("/auth/v1/user")) return Response.json({ id: userId, email: "synthetic@example.test", role: "authenticated" });
      return new Response("synthetic outage", { status: 503 });
    });
    const response = await request(exportHandler, {});
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("No partial export") });
  });

  it("requires recent authentication and literal deletion confirmation before creating a barrier", async () => {
    const oldAuth = await request(deleteHandler, { confirmation: "DELETE" }, makeJwt(Math.floor(Date.now() / 1000) - 900));
    expect(oldAuth.status).toBe(401);
    expect(requests.some(({ path }) => path.endsWith("begin_account_deletion"))).toBe(false);
    const missingConfirmation = await request(deleteHandler, { confirmation: "delete" });
    expect(missingConfirmation.status).toBe(400);
    expect(requests.some(({ path }) => path.endsWith("begin_account_deletion"))).toBe(false);
  });

  it("removes owner files and records before Auth identity and reports success only after verification", async () => {
    const response = await request(deleteHandler, { confirmation: "DELETE" });
    expect(response.status, JSON.stringify(requests.map(({ method, path }) => `${method} ${path}`))).toBe(200);
    expect(await response.json()).toEqual({ status: "deleted" });
    expect(requests.findIndex(({ path, method }) => path === "/storage/v1/object/resumes" && method === "DELETE"))
      .toBeLessThan(requests.findIndex(({ path, method }) => path === `/auth/v1/admin/users/${userId}` && method === "DELETE"));
    expect(requests.some(({ path }) => path.endsWith("account_deletion_verified"))).toBe(true);
  });

  it("keeps a failed storage deletion pending and does not delete database rows or identity", async () => {
    failStorageDelete = true;
    const response = await request(deleteHandler, { confirmation: "DELETE" });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "pending" });
    expect(requests.some(({ path, method }) => path.startsWith("/rest/v1/") && method === "DELETE")).toBe(false);
    expect(requests.some(({ path, method }) => path.startsWith("/auth/v1/admin/users/") && method === "DELETE")).toBe(false);
  });

  it("does not claim deletion when final database verification is incomplete", async () => {
    reportDeletionVerified = false;
    const response = await request(deleteHandler, { confirmation: "DELETE" });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "pending" });
    expect(identityDeleted).toBe(true);
  });

  it("does not claim completion while an agent run remains active", async () => {
    includeRunningAgent = true;
    const realNow = Date.now();
    let calls = 0;
    vi.spyOn(Date, "now").mockImplementation(() => ++calls <= 2 ? realNow : realNow + 96_000);
    const responsePromise = request(deleteHandler, { confirmation: "DELETE" });
    const response = await responsePromise;
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ status: "pending" });
    expect(requests.some(({ path, method }) => path.startsWith("/auth/v1/admin/users/") && method === "DELETE")).toBe(false);
  });
});
