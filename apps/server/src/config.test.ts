import { describe, expect, it } from "vitest";
import { loadServerConfig } from "./config";

describe("server config", () => {
  it("uses defaults when env is empty", () => {
    const config = loadServerConfig({});
    expect(config.port).toBe(3000);
    expect(config.databasePath.endsWith("/data/kanset.db")).toBe(true);
  });

  it("reads PORT and KANSET_DATABASE_PATH", () => {
    const config = loadServerConfig({ PORT: "4000", KANSET_DATABASE_PATH: "/tmp/x.db" });
    expect(config).toEqual({ port: 4000, databasePath: "/tmp/x.db" });
  });

  it("rejects an invalid PORT", () => {
    expect(() => loadServerConfig({ PORT: "not-a-port" })).toThrow();
  });
});
