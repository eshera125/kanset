import { closeSync, openSync, readSync, statSync } from "node:fs";

const CHUNK = 256 * 1024;
const OPERATION_TIMEOUT_MS = 60 * 60_000;
const MAX_LIST_PAGES = 100;
export interface DriveFile {
  id: string;
  name: string;
  createdTime: string;
}
export interface BackupDrive {
  upload(path: string, name: string, signal?: AbortSignal): Promise<DriveFile>;
  list(signal?: AbortSignal): Promise<DriveFile[]>;
  download(id: string): Promise<Response>;
  delete(id: string, signal?: AbortSignal): Promise<void>;
}
export interface GoogleCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export class GoogleDrive implements BackupDrive {
  constructor(
    private readonly credentials: GoogleCredentials,
    private readonly instanceId: string,
    private readonly request: typeof fetch = fetch,
    private readonly requestTimeoutMs = 60_000,
  ) {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(instanceId)) throw new Error("Invalid backup instance ID");
  }
  private async boundedRequest(
    input: string | URL | Request,
    init: RequestInit = {},
    headersOnly = false,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    timer.unref();
    try {
      const response = await this.request(input, {
        ...init,
        signal: init.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal,
      });
      if (!headersOnly) return response;
      clearTimeout(timer);
      return response;
    } catch (error) {
      clearTimeout(timer);
      throw error;
    }
  }
  private async token(signal: AbortSignal): Promise<string> {
    const response = await this.boundedRequest("https://oauth2.googleapis.com/token", {
      method: "POST",
      signal,
      redirect: "error",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.credentials.clientId,
        client_secret: this.credentials.clientSecret,
        refresh_token: this.credentials.refreshToken,
        grant_type: "refresh_token",
      }),
    });
    if (!response.ok) throw new Error(`Google OAuth failed (${response.status})`);
    const data = (await response.json()) as { access_token?: unknown };
    if (typeof data.access_token !== "string" || !data.access_token)
      throw new Error("Invalid Google OAuth response");
    return data.access_token;
  }
  async upload(path: string, name: string, abort?: AbortSignal): Promise<DriveFile> {
    const timeout = AbortSignal.timeout(OPERATION_TIMEOUT_MS);
    const signal = abort ? AbortSignal.any([abort, timeout]) : timeout;
    const size = statSync(path).size;
    if (!size) throw new Error("Empty backup");
    let token = await this.token(signal);
    const init = await this.boundedRequest(
      "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,createdTime",
      {
        method: "POST",
        signal,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "x-upload-content-type": "application/octet-stream",
          "x-upload-content-length": String(size),
        },
        body: JSON.stringify({
          name,
          appProperties: { kansetBackup: "1", kansetInstance: this.instanceId },
        }),
        redirect: "error",
      },
    );
    if (!init.ok) throw new Error(`Drive upload initiation failed (${init.status})`);
    const location = init.headers.get("location");
    if (!location) throw new Error("Drive upload session missing");
    const url = new URL(location);
    if (
      url.protocol !== "https:" ||
      (url.hostname !== "www.googleapis.com" &&
        url.hostname !== "googleapis.com" &&
        !url.hostname.endsWith(".googleapis.com")) ||
      url.username ||
      url.password
    )
      throw new Error("Invalid Drive upload session");
    const fd = openSync(path, "r");
    try {
      let offset = 0;
      let retries = 0;
      while (offset < size) {
        let retried = false;
        const length = Math.min(CHUNK, size - offset);
        const buffer = Buffer.alloc(length);
        if (readSync(fd, buffer, 0, length, offset) !== length)
          throw new Error("Backup spool changed");
        let response: Response;
        try {
          response = await this.boundedRequest(url, {
            method: "PUT",
            signal,
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/octet-stream",
              "content-length": String(length),
              "content-range": `bytes ${offset}-${offset + length - 1}/${size}`,
            },
            body: buffer,
            redirect: "manual",
          });
        } catch (error) {
          if (signal.aborted) throw error;
          response = new Response(null, { status: 503 });
        }
        if (response.status === 200 || response.status === 201) {
          if (offset + length !== size) throw new Error("Drive completed upload prematurely");
          const data = (await response.json()) as DriveFile;
          if (!data.id || !data.name || !data.createdTime)
            throw new Error("Invalid Drive upload response");
          return data;
        }
        if (response.status === 401) {
          token = await this.token(signal);
        }
        if (response.status === 401 || response.status >= 500 || response.status === 429) {
          if (++retries > 4) throw new Error("Drive upload retries exhausted");
          retried = true;
          response = await this.boundedRequest(url, {
            method: "PUT",
            signal,
            headers: {
              authorization: `Bearer ${token}`,
              "content-length": "0",
              "content-range": `bytes */${size}`,
            },
            redirect: "manual",
          });
          if (response.status === 401) {
            if (++retries > 4) throw new Error("Drive upload authorization retries exhausted");
            token = await this.token(signal);
            continue;
          }
          if (response.status === 200 || response.status === 201) {
            if (offset + length !== size) throw new Error("Drive completed upload prematurely");
            const data = (await response.json()) as DriveFile;
            if (!data.id || !data.name || !data.createdTime)
              throw new Error("Invalid Drive upload response");
            return data;
          }
        }
        if (response.status !== 308) throw new Error(`Drive upload failed (${response.status})`);
        const range = response.headers.get("range");
        const match = range?.match(/^bytes=0-(\d+)$/);
        const next = match ? Number(match[1]) + 1 : 0;
        if (!Number.isSafeInteger(next) || next < offset || next > offset + length || next >= size)
          throw new Error("Invalid Drive upload range");
        if (next === offset) {
          if (!retried && ++retries > 4) throw new Error("Drive upload made no progress");
        } else retries = 0;
        offset = next;
      }
      throw new Error("Drive upload did not complete");
    } finally {
      closeSync(fd);
    }
  }
  async list(abort?: AbortSignal): Promise<DriveFile[]> {
    const timeout = AbortSignal.timeout(OPERATION_TIMEOUT_MS);
    const signal = abort ? AbortSignal.any([abort, timeout]) : timeout;
    const token = await this.token(signal);
    const files: DriveFile[] = [];
    const seenPages = new Set<string>();
    const seenFiles = new Set<string>();
    let pageToken: string | undefined;
    let pages = 0;
    do {
      if (++pages > MAX_LIST_PAGES) throw new Error("Drive pagination limit exceeded");
      const params = new URLSearchParams({
        q: `trashed = false and appProperties has { key='kansetBackup' and value='1' } and appProperties has { key='kansetInstance' and value='${this.instanceId}' }`,
        fields: "nextPageToken,files(id,name,createdTime)",
        pageSize: "1000",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const response = await this.boundedRequest(
        `https://www.googleapis.com/drive/v3/files?${params}`,
        {
          headers: { authorization: `Bearer ${token}` },
          signal,
          redirect: "error",
        },
      );
      if (!response.ok) throw new Error(`Drive list failed (${response.status})`);
      const data = (await response.json()) as { files?: DriveFile[]; nextPageToken?: string };
      if (!Array.isArray(data.files)) throw new Error("Invalid Drive list response");
      for (const f of data.files) {
        if (
          !f ||
          typeof f.id !== "string" ||
          !f.id ||
          typeof f.name !== "string" ||
          !f.name ||
          typeof f.createdTime !== "string" ||
          !Number.isFinite(Date.parse(f.createdTime)) ||
          seenFiles.has(f.id)
        )
          throw new Error("Invalid Drive list response");
        seenFiles.add(f.id);
      }
      files.push(...data.files);
      pageToken = data.nextPageToken;
      if (pageToken) {
        if (typeof pageToken !== "string" || seenPages.has(pageToken))
          throw new Error("Invalid Drive pagination");
        seenPages.add(pageToken);
      }
    } while (pageToken);
    return files;
  }
  async download(id: string): Promise<Response> {
    const signal = AbortSignal.timeout(OPERATION_TIMEOUT_MS);
    const token = await this.token(signal);
    const response = await this.boundedRequest(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`,
      { headers: { authorization: `Bearer ${token}` }, redirect: "error", signal },
      true,
    );
    if (!response.ok || !response.body)
      throw new Error(`Drive download failed (${response.status})`);
    return response;
  }
  async delete(id: string, abort?: AbortSignal): Promise<void> {
    const timeout = AbortSignal.timeout(OPERATION_TIMEOUT_MS);
    const signal = abort ? AbortSignal.any([abort, timeout]) : timeout;
    const token = await this.token(signal);
    const response = await this.boundedRequest(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
        signal,
      },
    );
    if (!response.ok) throw new Error(`Drive deletion failed (${response.status})`);
  }
}
