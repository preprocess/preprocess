import path from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

// As apps/app/vite.config.ts: @preprocess/ui ships TypeScript source, and
// Base UI reaches one CommonJS module.
const uiCommonJs = [
  "@preprocess/ui > @base-ui/react > use-sync-external-store/shim",
  "@preprocess/ui > @base-ui/react > @base-ui/utils > use-sync-external-store/shim",
  "@preprocess/ui > @base-ui/react > @base-ui/utils > use-sync-external-store/shim/with-selector",
];

export default defineConfig({
  root,
  publicDir: path.join(root, "../../../apps/app/public"),
  plugins: [react(), tailwindcss()],
  resolve: { dedupe: ["react", "react-dom"] },
  optimizeDeps: { include: uiCommonJs, exclude: ["@preprocess/ui"] },
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  preview: { host: "127.0.0.1", port: 4173, strictPort: true },
  build: { outDir: path.join(root, "../dist/react"), emptyOutDir: true },
});
