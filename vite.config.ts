import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";
import { resolveAIProviderConfig } from "./supabase/functions/_shared/ai-provider.ts";
import { localAIPlugin } from "./scripts/local-ai/vite-plugin.ts";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const isDevelopment = mode === "development";
  const providerKind = isDevelopment
    ? resolveAIProviderConfig(env, { defaultProvider: "ollama", requireOllamaLoopback: true }).kind
    : env.VITE_RESUME_AI_PROVIDER === "ollama" ? "ollama" : "anthropic";
  return {
    worker: {
      format: "es",
    },
    server: {
      host: "127.0.0.1",
      port: 8080,
      strictPort: true,
      hmr: {
        host: "127.0.0.1",
        overlay: false,
      },
    },
    optimizeDeps: {
      include: [
        "react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime",
        "react-router", "react-router-dom", "@tanstack/react-query",
      ],
    },
    plugins: [react(), mode === "development" && componentTagger(), isDevelopment && localAIPlugin(env)].filter(Boolean),
    define: { __CFF_AI_PROVIDER__: JSON.stringify(providerKind) },
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
      dedupe: [
        "react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime",
        "react-router", "react-router-dom", "@tanstack/react-query", "@tanstack/query-core",
      ],
    },
  };
});
