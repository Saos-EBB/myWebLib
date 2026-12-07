import { defineConfig } from "vite";

// Kernel läuft separat (demo/server.ts); im Betrieb verteilt Caddy /api an den Kernel.
const api = `http://127.0.0.1:${process.env.KERNEL_PORT ?? "8790"}`;
export default defineConfig({
  root: import.meta.dirname,
  build: { target: "es2022" },
  server: { proxy: { "/api": api } },
  preview: { proxy: { "/api": api } },
});
