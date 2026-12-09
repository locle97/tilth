import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `pnpm dev`: the API runs on 4748 and Vite proxies to it, so the browser only sees 4747.
const api = process.env.TILTH_API ?? "http://127.0.0.1:4748";

export default defineConfig({
  plugins: [react()],
  build: { chunkSizeWarningLimit: 1500 },
  server: {
    host: "127.0.0.1",
    port: 4747,
    strictPort: true,
    proxy: { "/api": { target: api, ws: true, changeOrigin: false } },
  },
  preview: { host: "127.0.0.1", port: 4747, strictPort: true },
});
