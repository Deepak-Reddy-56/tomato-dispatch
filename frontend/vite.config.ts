import { defineConfig } from "vite";
import { fileURLToPath, URL } from "node:url";
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "/app/",
  build: {
    outDir: fileURLToPath(new URL("../public/portal", import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
  },
  esbuild: { jsx: "automatic" },
});
