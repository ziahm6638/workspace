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
  build: {
    outDir: "dist/client",
    // Two files are larger than Vite's usual warning line, and both load only when used:
    // the meeting room (LiveKit) and the document editor.
    chunkSizeWarningLimit: 700,
    rolldownOptions: {
      output: {
        // Libraries that several sections share get files of their own. They change far less often
        // than the app, so a browser keeps them across releases, and no section carries a second copy.
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 30 },
            { name: "motion", test: /node_modules[\\/](motion|motion-dom|motion-utils|framer-motion)[\\/]/, priority: 20 },
          ],
        },
      },
    },
  },
  server: {
    host: ui.hostname,
    port: Number(ui.port) || 5173,
    strictPort: true,
    // ws: open documents are edited over a WebSocket under /api/docs.
    proxy: { "/api": { target: `http://localhost:${process.env.PORT || 3000}`, ws: true } },
  },
});
