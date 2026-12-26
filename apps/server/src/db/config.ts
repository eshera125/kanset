import { resolve } from "node:path";

export const DEFAULT_DATABASE_PATH = "./data/kanset.db";

export interface DatabaseConfig {
  readonly path: string;
}

export const loadDatabaseConfig = (env: NodeJS.ProcessEnv = process.env): DatabaseConfig => {
  const configured = env.KANSET_DATABASE_PATH?.trim();
  const rawPath = configured ? configured : DEFAULT_DATABASE_PATH;
  return { path: resolve(rawPath) };
};
