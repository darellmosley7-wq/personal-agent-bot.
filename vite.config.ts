import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const clientRoot = path.resolve("client");

export default defineConfig({
  root: clientRoot,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@hatch/space-sdk/client": path.resolve("vendor/space-sdk/client.tsx"),
      "@hatch/space-sdk/fields": path.resolve("vendor/space-sdk/fields.ts"),
    },
  },
  build: {
    outDir: path.resolve("client/dist"),
    emptyOutDir: true,
  },
  server: {
    host: "0.0.0.0",
    port: 4722,
    strictPort: true,
    proxy: {
      "/actions": "http://127.0.0.1:4721",
      "/auth": "http://127.0.0.1:4721",
      "/api": "http://127.0.0.1:4721",
      "/health": "http://127.0.0.1:4721",
    },
  },
});
