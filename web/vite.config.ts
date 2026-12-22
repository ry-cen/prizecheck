import { defineConfig } from "vite";
import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { riftboundEntryPlugin } from "./vite-riftbound-plugin";
import { scannerEntryPlugin } from "./vite-scanner-plugin";

const gateway = `http://127.0.0.1:${process.env.AUTH_PORT || 3001}`;

export default defineConfig({
  root: "web",
  plugins: [tailwindcss(), scannerEntryPlugin(), riftboundEntryPlugin(gateway)],
  // The scanner recognizer runs in a module worker.
  worker: { format: "es" },
  // The verification gate gives each concurrent dev server its own dependency cache.
  cacheDir: process.env.VITE_CACHE_DIR || undefined,
  server: {
    host: "127.0.0.1",
    port: Number(process.env.WEB_PORT || 5173),
    proxy: {
      "/auth": gateway,
      "/api": gateway,
    },
  },
  build: {
    outDir: "../dist/web",
    emptyOutDir: true,
    // Three HTML entries: the app, the scanner (served at /collection/scan, cross-origin isolated) and Riftbound (served
    // at /riftbound, only while the gateway has Riftbound on).
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        scan: resolve(__dirname, "scan.html"),
        riftbound: resolve(__dirname, "riftbound.html"),
      },
    },
  },
});
