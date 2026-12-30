import { lstatSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

/** Register only after creating both volumes. A previously registered missing volume fails closed. */
export function provisionBackupVolumes(
  db: DatabaseSync,
  volumes: { attachments: string; wallpapers: string },
  newInstance: boolean,
): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    const get = db.prepare("SELECT path FROM backup_volumes WHERE kind = ?");
    const insert = db.prepare("INSERT INTO backup_volumes(kind, path) VALUES (?, ?)");
    for (const [kind, value] of Object.entries(volumes)) {
      const path = resolve(value);
      const prior = get.get(kind) as { path: string } | undefined;
      if (prior && prior.path !== path)
        throw new Error("Backup volume path changed; administrator intervention required");
      if (!prior) {
        // Existing referenced wallpapers must never be treated as an empty new volume.
        if (kind === "wallpapers") {
          const wallpaperTables = (
            db
              .prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table' " +
                  "AND name IN ('project_wallpapers', 'workspace_wallpapers', 'user_wallpapers', 'task_covers', 'task_cover_assets')",
              )
              .all() as Array<{ name: string }>
          ).map((row) => row.name);
          const hasReferencedWallpapers = wallpaperTables.some(
            (table) =>
              Number(
                (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number })
                  .count,
              ) > 0,
          );
          if (hasReferencedWallpapers) {
            lstatSync(path);
          }
        }
        if (!newInstance) lstatSync(path);
        mkdirSync(path, { recursive: true, mode: 0o700 });
      }
      if (!lstatSync(path).isDirectory()) throw new Error("Invalid backup volume");
      if (!prior) insert.run(kind, path);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
