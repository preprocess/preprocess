import path from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const root = path.dirname(fileURLToPath(import.meta.url));

// No React plugin: Effect UI renders through its own host. Tailwind and
// @preprocess/ui/styles.css give the same tokens as the React spike.
export default defineConfig({
  root,
  publicDir: path.join(root, "../../../apps/app/public"),
  plugins: [tailwindcss()],
  server: { host: "127.0.0.1", port: 5174, strictPort: true },
  preview: { host: "127.0.0.1", port: 4174, strictPort: true },
  build: { outDir: path.join(root, "../dist/effect-ui"), emptyOutDir: true },
});
