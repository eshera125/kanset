import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import type { ProjectWallpaperMimeType } from "@kanset/shared";

const STORAGE_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const MIME_EXTENSIONS: Record<ProjectWallpaperMimeType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46];
const WEBP_SIGNATURE = [0x57, 0x45, 0x42, 0x50];

const matchesAt = (bytes: Uint8Array, offset: number, signature: readonly number[]): boolean => {
  if (bytes.length < offset + signature.length) {
    return false;
  }
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[offset + index] !== signature[index]) {
      return false;
    }
  }
  return true;
};

export const detectProjectWallpaperMime = (bytes: Uint8Array): ProjectWallpaperMimeType | null => {
  if (matchesAt(bytes, 0, PNG_SIGNATURE)) {
    return "image/png";
  }
  if (matchesAt(bytes, 0, JPEG_SIGNATURE)) {
    return "image/jpeg";
  }
  if (matchesAt(bytes, 0, RIFF_SIGNATURE) && matchesAt(bytes, 8, WEBP_SIGNATURE)) {
    return "image/webp";
  }
  return null;
};

export const projectWallpaperExtension = (mime: ProjectWallpaperMimeType): string =>
  MIME_EXTENSIONS[mime];

export const projectWallpaperChecksum = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

export const sanitizeProjectWallpaperFilename = (
  name: string | null | undefined,
  mime: ProjectWallpaperMimeType,
): string => {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[^A-Za-z0-9._ -]/g, "_")
    .trim()
    .slice(0, 120);
  return cleaned.length > 0 ? cleaned : `wallpaper.${MIME_EXTENSIONS[mime]}`;
};

export class ProjectWallpaperStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = resolve(dir);
  }

  private resolveKeyPath(storageKey: string): string | null {
    if (
      !STORAGE_KEY_PATTERN.test(storageKey) ||
      storageKey.includes("..") ||
      storageKey.includes("/") ||
      storageKey.includes("\\")
    ) {
      return null;
    }
    const target = resolve(this.dir, storageKey);
    if (!target.startsWith(`${this.dir}${sep}`)) {
      return null;
    }
    return target;
  }

  write(bytes: Uint8Array, mime: ProjectWallpaperMimeType): string {
    mkdirSync(this.dir, { recursive: true });
    const storageKey = `${randomUUID()}.${MIME_EXTENSIONS[mime]}`;
    const target = this.resolveKeyPath(storageKey);
    if (!target) {
      throw new Error("failed to allocate wallpaper storage key");
    }
    const tempPath = resolve(this.dir, `.tmp-${randomUUID()}`);
    try {
      writeFileSync(tempPath, bytes);
      renameSync(tempPath, target);
    } catch (error) {
      try {
        rmSync(tempPath, { force: true });
      } catch {
        // best-effort cleanup
      }
      throw error;
    }
    return storageKey;
  }

  read(storageKey: string): Buffer | null {
    const target = this.resolveKeyPath(storageKey);
    if (!target) {
      return null;
    }
    try {
      return readFileSync(target);
    } catch {
      return null;
    }
  }

  remove(storageKey: string | null | undefined): void {
    if (!storageKey) {
      return;
    }
    const target = this.resolveKeyPath(storageKey);
    if (!target) {
      return;
    }
    try {
      rmSync(target, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return;
      }
      console.error(
        "failed to remove wallpaper file",
        storageKey,
        error instanceof Error ? error.message : error,
      );
    }
  }
}
