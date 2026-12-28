import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/backups/cli.ts"],
  format: ["esm"],
  target: "node22",
  clean: true,
  sourcemap: true,
  noExternal: ["@kanset/shared"],
  removeNodeProtocol: false,
});
