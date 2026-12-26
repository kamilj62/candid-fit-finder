import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.join(projectRoot, "dev-preview"),
  cacheDir: path.join(projectRoot, "node_modules/.vite-visual-preview"),
  envDir: false,
  publicDir: path.join(projectRoot, "public"),
  server: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
    fs: { allow: [projectRoot] },
  },
  plugins: [react()],
  define: { __CFF_AI_PROVIDER__: JSON.stringify("anthropic") },
  resolve: {
    alias: { "@": path.join(projectRoot, "src") },
    dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
  },
  build: { write: false },
});
