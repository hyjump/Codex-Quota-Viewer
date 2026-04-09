import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: {
      "main/index": "src/main/index.ts",
      "preload/index": "src/preload/index.ts",
    },
    format: ["cjs"],
    outDir: "dist-electron",
    target: "node24",
    platform: "node",
    sourcemap: true,
    clean: true,
    splitting: false,
    external: ["electron"],
    outExtension() {
      return {
        js: ".cjs",
      };
    },
  },
]);
