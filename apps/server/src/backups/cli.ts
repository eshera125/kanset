import { resolve } from "node:path";
import { loadDatabaseConfig } from "../db/config";
import { restoreRemote } from "./restore";
import { loadBackupConfig } from "./config";

async function main(): Promise<void> {
  const [command, id, destination, ...extra] = process.argv.slice(2);
  if (
    extra.length ||
    (command !== "list" && command !== "restore") ||
    (command === "list" && (id || destination)) ||
    (command === "restore" && (!id || !destination))
  )
    throw new Error("Usage: node dist/backups/cli.js list | restore <backup-id> <new-directory>");
  const config = loadBackupConfig(process.env, loadDatabaseConfig().path);
  if (!config) throw new Error("Backup configuration is required");
  if (command === "list") {
    const files = await config.drive.list();
    for (const file of files) console.log(`${file.id}\t${file.createdTime}\t${file.name}`);
    return;
  }
  await restoreRemote(config.drive, id!, resolve(destination!), config.passphrase);
  console.log("Restore completed in new directory");
}
void main().catch(() => {
  console.error("Backup command failed; verify configuration, archive, and destination");
  process.exitCode = 1;
});
