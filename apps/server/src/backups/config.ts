import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { GoogleDrive } from "./drive";

export interface BackupConfig {
  drive: GoogleDrive;
  passphrase: string;
  retention: number;
  intervalMs: number;
  attachments: string;
}
export function loadBackupConfig(
  env: NodeJS.ProcessEnv,
  databasePath: string,
): BackupConfig | null {
  if (!env.KANSET_BACKUP_INTERVAL_HOURS) return null;
  const intervalHours = Number(env.KANSET_BACKUP_INTERVAL_HOURS);
  const retention = Number(env.KANSET_BACKUP_RETENTION ?? "7");
  if (
    !Number.isInteger(intervalHours) ||
    intervalHours < 1 ||
    intervalHours > 8760 ||
    !Number.isInteger(retention) ||
    retention < 1 ||
    retention > 10000
  )
    throw new Error("Invalid backup schedule or retention");
  const clientId = env.KANSET_GOOGLE_CLIENT_ID;
  const clientSecret = env.KANSET_GOOGLE_CLIENT_SECRET;
  const refreshToken = env.KANSET_GOOGLE_REFRESH_TOKEN;
  const instanceId = env.KANSET_BACKUP_INSTANCE_ID;
  const passphraseFile = env.KANSET_BACKUP_PASSPHRASE_FILE;
  if (!clientId || !clientSecret || !refreshToken || !instanceId || !passphraseFile)
    throw new Error("Missing backup configuration");
  const passphrase = readFileSync(passphraseFile, "utf8").replace(/\r?\n$/, "");
  if (!passphrase) throw new Error("Backup passphrase is required");
  return {
    drive: new GoogleDrive({ clientId, clientSecret, refreshToken }, instanceId),
    passphrase,
    retention,
    intervalMs: intervalHours * 3600000,
    attachments: resolve(env.KANSET_ATTACHMENTS_DIR || join(dirname(databasePath), "attachments")),
  };
}
