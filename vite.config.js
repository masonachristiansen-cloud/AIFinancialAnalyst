import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Locally the API runs as a separate node process (server/dev.mjs); in
// production the hosting platform serves api/analyze.js at the same path. The
// proxy is applied to `preview` as well, so a local preview of the production
// build behaves the way the deployed site does.
const proxy = {
  "/api": {
    target: `http://localhost:${process.env.API_PORT || 8787}`,
    changeOrigin: true,
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { proxy },
  preview: { proxy },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
