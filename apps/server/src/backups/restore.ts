import { createWriteStream, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { restoreEncryptedArchive } from "./archive";
import type { BackupDrive } from "./drive";

export async function restoreRemote(
  drive: BackupDrive,
  id: string,
  destination: string,
  passphrase: string,
): Promise<void> {
  if (!(await drive.list()).some((file) => file.id === id))
    throw new Error("Backup not found in configured Drive scope");
  const dir = mkdtempSync(join(tmpdir(), "kanset-download-"));
  try {
    const archive = join(dir, "backup.enc");
    const response = await drive.download(id);
    if (!response.ok || !response.body) throw new Error("Backup download failed");
    await pipeline(
      Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
      createWriteStream(archive, { flags: "wx", mode: 0o600 }),
    );
    restoreEncryptedArchive(archive, destination, passphrase);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
