import type { Connect, Plugin } from "vite";
import { resolveAIProviderConfig } from "../../supabase/functions/_shared/ai-provider.ts";
import { RESUME_PARSER_REVISION } from "../../supabase/functions/_shared/resume-parser.ts";
import { createLocalResumeHandler } from "./middleware.ts";

function isLoopback(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

export function localAIPlugin(env: Record<string, string | undefined>): Plugin {
  const config = resolveAIProviderConfig(env, { defaultProvider: "ollama", requireOllamaLoopback: true });
  const supabaseUrl = env.VITE_SUPABASE_URL;
  const publicKey = env.VITE_SUPABASE_PUBLISHABLE_KEY || env.VITE_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !publicKey) throw new Error("Set the existing VITE Supabase URL and public key before starting the local AI route.");
  const handler = createLocalResumeHandler({ config, supabaseUrl, publicKey });

  return {
    name: "candid-fit-finder-local-ai",
    apply: "serve",
    configureServer(server) {
      console.info(`[local-ai] parser module loaded: ${RESUME_PARSER_REVISION}`);
      server.middlewares.use("/__local-ai/parse-resume", ((req, res, _next) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.setHeader("Allow", "POST");
          res.end(JSON.stringify({ error: "Method not allowed" }));
          return;
        }
        if (!isLoopback(req.socket.remoteAddress)) {
          res.statusCode = 403;
          res.end(JSON.stringify({ error: "Local AI route is only available from this device" }));
          return;
        }
        res.setHeader("X-CFF-Parser-Revision", RESUME_PARSER_REVISION);
        void (async () => {
          const controller = new AbortController();
          req.on("aborted", () => controller.abort());
          res.on("close", () => {
            if (!res.writableEnded) controller.abort();
          });
          try {
            const chunks: Uint8Array[] = [];
            let bytes = 0;
            for await (const chunk of req) {
              const value = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
              bytes += value.byteLength;
              if (bytes > 96 * 1024) {
                res.statusCode = 413;
                res.end(JSON.stringify({ error: "Request is too large" }));
                return;
              }
              chunks.push(value);
            }
            const headers = new Headers();
            for (const [key, value] of Object.entries(req.headers)) {
              if (typeof value === "string") headers.set(key, value);
            }
            const request = new Request("http://127.0.0.1/__local-ai/parse-resume", {
              method: "POST",
              headers,
              body: Buffer.concat(chunks),
              signal: controller.signal,
            });
            const response = await handler(request);
            if (res.destroyed) return;
            res.statusCode = response.status;
            response.headers.forEach((value, key) => res.setHeader(key, value));
            res.end(Buffer.from(await response.arrayBuffer()));
          } catch {
            if (res.destroyed) return;
            res.statusCode = 400;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(JSON.stringify({ error: "Local AI request could not be processed" }));
          }
        })();
      }) as Connect.NextHandleFunction);
    },
  };
}
