import path from "path";

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const devProxy = {
  target: process.env.FLZX_DEV_BACKEND || "http://127.0.0.1:6365",
  changeOrigin: false,
};

export default defineConfig({
  cacheDir: "/home/agent/.tmp/flzx-map-26/vite-cache-26",
  plugins: [react()],
  base: process.env.VITE_BASE || "/",
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  server: {
    port: 3000,
    host: "0.0.0.0",
    proxy: {
      "/api/v1/": devProxy,
      "/system-info": { ...devProxy, ws: true },
    },
  },
});
