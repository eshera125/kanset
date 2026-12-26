import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "apps/server/src/**/*.test.ts",
      "packages/shared/src/**/*.test.ts",
      "apps/web/src/**/*.test.ts",
    ],
  },
});
