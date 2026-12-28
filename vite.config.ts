import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Electron 45.8.2 ships Chromium 156 (Node 24); the renderer never runs
    // in older browsers, so avoid lowering syntax unnecessarily.
    target: process.env.ACP_MOBILE ? "chrome115" : "chrome156",
  },
  server: {
    port: 5199,
    strictPort: true,
  },
});
