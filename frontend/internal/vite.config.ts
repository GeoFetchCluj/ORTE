import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const fixturesDir = path.resolve(__dirname, "../../contracts/fixtures");
const processedDir = path.resolve(__dirname, "../../data/processed");

// Zone 1 internal_api (FastAPI) has no CORS middleware (P3 lane), so the dashboard
// talks to it same-origin through this dev/preview proxy instead (see DECISIONS.md).
const INTERNAL_API_TARGET = process.env.ORTE_INTERNAL_API_TARGET ?? "http://127.0.0.1:8001";
const proxy = {
  "/api/internal": { target: INTERNAL_API_TARGET, changeOrigin: true },
  "/health": { target: INTERNAL_API_TARGET, changeOrigin: true },
};

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@fixtures": fixturesDir,
      "@processed": processedDir,
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy,
    fs: {
      allow: [path.resolve(__dirname), fixturesDir, processedDir],
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
    proxy,
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    chunkSizeWarningLimit: 1100,
    rollupOptions: {
      output: {
        manualChunks: {
          maplibre: ["maplibre-gl"],
          react: ["react", "react-dom"],
        },
      },
    },
  },
});
