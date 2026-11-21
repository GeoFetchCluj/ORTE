import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const fixturesDir = path.resolve(__dirname, "../../contracts/fixtures");

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@fixtures": fixturesDir,
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5174,
    fs: {
      allow: [path.resolve(__dirname), fixturesDir],
    },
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
