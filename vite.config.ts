import { copyFileSync, mkdirSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";

// MapLibre v6 loads its web worker from a URL next to its own module, which breaks once Vite
// bundles it. Serve the (self-contained) worker file from /public and point MapLibre at it.
mkdirSync("public/vendor", { recursive: true });
copyFileSync("node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs", "public/vendor/maplibre-gl-worker.mjs");

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare()],
  server: { host: true, port: 5173 },
});
