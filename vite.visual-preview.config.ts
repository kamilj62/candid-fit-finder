import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.join(projectRoot, "dev-preview"),
  envDir: false,
  publicDir: path.join(projectRoot, "public"),
  server: {
    host: "127.0.0.1",
    port: 8081,
    strictPort: true,
    fs: { allow: [projectRoot] },
  },
  plugins: [react()],
  resolve: {
    alias: { "@": path.join(projectRoot, "src") },
    dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"],
  },
  build: { write: false },
});
