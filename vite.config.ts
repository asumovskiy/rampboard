import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => ({
  base: "./",
  server: { host: "127.0.0.1" },
  build: {
    outDir: mode === "playground" ? "site" : "dist",
    assetsInlineLimit: 0,
  },
  optimizeDeps: { exclude: ["@electric-sql/pglite"] },
  worker: { format: "es" },
  test: { include: ["tests/*.test.ts"], hookTimeout: 30000 },
}));
