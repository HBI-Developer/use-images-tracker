import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  target: "es2019",
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: false,
  external: ["react"],
  banner: { js: '"use client";' },
  outExtension({ format }) {
    return { js: format === "cjs" ? ".cjs" : ".js" };
  },
});
