import { loadDatabaseConfig } from "./db/config";

export interface ServerConfig {
  readonly port: number;
  readonly databasePath: string;
}

export const loadServerConfig = (env: NodeJS.ProcessEnv = process.env): ServerConfig => {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${env.PORT}`);
  }
  return { port, databasePath: loadDatabaseConfig(env).path };
};
