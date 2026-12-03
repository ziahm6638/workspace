import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `bun run dev` serves the interface here and passes /api to the app server.
// DEV_UI_URL and PORT move the two when several copies run at once (deploy/dev/source.sh).
const ui = new URL(process.env.DEV_UI_URL || "http://localhost:5173");

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": new URL("./src", import.meta.url).pathname } },
  build: { outDir: "dist/client" },
  server: {
    host: ui.hostname,
    port: Number(ui.port) || 5173,
    strictPort: true,
    proxy: { "/api": `http://localhost:${process.env.PORT || 3000}` },
  },
});
