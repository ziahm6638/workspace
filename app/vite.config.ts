import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `bun run dev` serves the interface here and passes /api to the app server.
// DEV_UI_URL and PORT move the two when several copies run at once (deploy/dev/source.sh).
const ui = new URL(process.env.DEV_UI_URL || "http://localhost:5173");

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: "@", replacement: new URL("./src", import.meta.url).pathname },
      // The merging engine behind Docs is WebAssembly. Its "browser" build loads that by
      // itself; the build Vite would pick while developing needs a plugin to do it.
      { find: /^loro-crdt$/, replacement: "loro-crdt/browser" },
    ],
  },
  optimizeDeps: { exclude: ["loro-crdt"] },
  build: { outDir: "dist/client" },
  server: {
    host: ui.hostname,
    port: Number(ui.port) || 5173,
    strictPort: true,
    // ws: open documents are edited over a WebSocket under /api/docs.
    proxy: { "/api": { target: `http://localhost:${process.env.PORT || 3000}`, ws: true } },
  },
});
