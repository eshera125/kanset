import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage } from "node:http";
import type { RequestOptions as HttpsRequestOptions } from "node:https";
import { Readable } from "node:stream";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  CALENDAR_FEED_TOKENS_MAX_PER_USER,
  CALENDAR_SUBSCRIPTIONS_MAX_PER_USER,
  type CalendarEventsResponse,
  type CalendarFeedTokenDto,
  type CalendarFeedTokenListResponse,
  type CalendarSubscriptionDto,
  type CalendarSubscriptionListResponse,
  type CalendarSubscriptionWarningDto,
  type CreateCalendarFeedTokenResponse,
  type ProjectDto,
  type ProjectRoleDto,
  type TaskDto,
  type WorkspaceDto,
  type WorkspaceRole,
} from "@kanset/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../app";
import { openDatabase, runMigrations } from "../db";
import {
  CalendarFetchError,
  isBlockedCalendarHostname,
  isBlockedCalendarIp,
  safeFetchCalendar,
  type CalendarFetchOptions,
  type CalendarRequestLike,
  type FetchLike,
  type LookupLike,
} from "./fetcher";
import {
  buildICS,
  escapeIcsText,
  foldIcsLine,
  formatIcsDateUtc,
  formatIcsDateTimeUtc,
  isCalendarIcsText,
  parseICS,
} from "./ics";
import { CALENDAR_SUBSCRIPTION_FETCH_CONCURRENCY, CalendarService } from "./service";

type App = ReturnType<typeof createApp>;

const openDatabases: { db: DatabaseSync; dir: string }[] = [];

const setup = (calendarFetch?: CalendarFetchOptions) => {
  const dir = mkdtempSync(join(tmpdir(), "kanset-calendar-"));
  const db = openDatabase(join(dir, "kanset.db"));
  openDatabases.push({ db, dir });
  runMigrations(db);
  const clock = { current: new Date("2026-05-01T00:00:00.000Z") };
  const app = createApp({ db, now: () => clock.current, calendarFetch });
  return { app, db, clock };
};

afterEach(() => {
  while (openDatabases.length > 0) {
    const entry = openDatabases.pop();
    if (entry) {
      entry.db.close();
      rmSync(entry.dir, { recursive: true, force: true });
    }
  }
});

const authHeaders = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
});

const jsonRequest = (body: unknown, token?: string): RequestInit => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    ...(token ? authHeaders(token) : {}),
  },
  body: JSON.stringify(body),
});

const methodRequest = (
  method: "POST" | "PATCH" | "PUT" | "DELETE",
  token?: string,
  body?: unknown,
): RequestInit => ({
  method,
  headers: {
    ...(body === undefined ? {} : { "content-type": "application/json" }),
    ...(token ? authHeaders(token) : {}),
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

interface RegisteredUser {
  id: string;
  token: string;
  email: string;
}

interface PendingFetch {
  readonly url: string;
  readonly release: () => void;
}

const register = async (app: App, email: string, displayName = "User"): Promise<RegisteredUser> => {
  const response = await app.request(
    "/api/auth/register",
    jsonRequest({ email, password: "correct-horse-battery", displayName }),
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as { user: { id: string }; token: string };
  return { id: body.user.id, token: body.token, email };
};

const createTeam = async (app: App, token: string, name = "Team"): Promise<WorkspaceDto> => {
  const response = await app.request("/api/workspaces", jsonRequest({ name }, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { workspace: WorkspaceDto }).workspace;
};

const addWorkspaceMember = async (
  app: App,
  token: string,
  workspaceId: string,
  userId: string,
  role: WorkspaceRole = "member",
): Promise<void> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/members`,
    jsonRequest({ userId, role }, token),
  );
  expect(response.status).toBe(201);
};

const createProject = async (
  app: App,
  token: string,
  workspaceId: string,
  body: Record<string, unknown>,
): Promise<ProjectDto> => {
  const response = await app.request(
    `/api/workspaces/${workspaceId}/projects`,
    jsonRequest(body, token),
  );
  expect(response.status).toBe(201);
  return ((await response.json()) as { project: ProjectDto }).project;
};

const listRoles = async (app: App, token: string, projectId: string): Promise<ProjectRoleDto[]> => {
  const response = await app.request(`/api/projects/${projectId}/roles`, {
    headers: authHeaders(token),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { roles: ProjectRoleDto[] }).roles;
};

const roleByPreset = (
  roles: ProjectRoleDto[],
  preset: ProjectRoleDto["preset"],
): ProjectRoleDto => {
  const role = roles.find((item) => item.preset === preset);
  if (!role) {
    throw new Error(`missing role preset: ${String(preset)}`);
  }
  return role;
};

const createRole = async (
  app: App,
  token: string,
  projectId: string,
  body: Record<string, unknown>,
): Promise<ProjectRoleDto> => {
  const response = await app.request(`/api/projects/${projectId}/roles`, jsonRequest(body, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { role: ProjectRoleDto }).role;
};

const addProjectMember = async (
  app: App,
  token: string,
  projectId: string,
  userId: string,
  roleId: string,
): Promise<void> => {
  const response = await app.request(
    `/api/projects/${projectId}/members`,
    jsonRequest({ userId, roleId }, token),
  );
  expect(response.status).toBe(201);
};

const createTask = async (
  app: App,
  token: string,
  projectId: string,
  body: Record<string, unknown>,
): Promise<TaskDto> => {
  const response = await app.request(`/api/projects/${projectId}/tasks`, jsonRequest(body, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { task: TaskDto }).task;
};

const getPersonalWorkspace = async (app: App, token: string): Promise<WorkspaceDto> => {
  const response = await app.request("/api/workspaces", { headers: authHeaders(token) });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { workspaces: WorkspaceDto[] };
  const personal = body.workspaces.find((workspace) => workspace.kind === "personal");
  if (!personal) {
    throw new Error("missing personal workspace");
  }
  return personal;
};

const createFeedToken = async (
  app: App,
  token: string,
  body: Record<string, unknown> = {},
): Promise<CreateCalendarFeedTokenResponse> => {
  const response = await app.request("/api/calendar/feed-tokens", jsonRequest(body, token));
  expect(response.status).toBe(201);
  return (await response.json()) as CreateCalendarFeedTokenResponse;
};

const createSubscription = async (
  app: App,
  token: string,
  body: Record<string, unknown>,
): Promise<CalendarSubscriptionDto> => {
  const response = await app.request("/api/calendar/subscriptions", jsonRequest(body, token));
  expect(response.status).toBe(201);
  return ((await response.json()) as { subscription: CalendarSubscriptionDto }).subscription;
};

const lookupPublic: LookupLike = async () => [{ address: "93.184.216.34", family: 4 }];

const lookupMap =
  (entries: Record<string, string | string[]>): LookupLike =>
  async (hostname) => {
    const entry = entries[hostname];
    if (!entry) {
      const error = new Error("ENOTFOUND");
      throw error;
    }
    const list = Array.isArray(entry) ? entry : [entry];
    return list.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }));
  };

const mockResponse = (options: {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
}): Response => {
  const status = options.status ?? 200;
  const headerMap = new Map(
    Object.entries(options.headers ?? {}).map(([key, value]): [string, string] => [
      key.toLowerCase(),
      value,
    ]),
  );
  const body = options.body ?? "";
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => headerMap.get(name.toLowerCase()) ?? null },
    body: null,
    text: async () => body,
  } as unknown as Response;
};

const mockStreamResponse = (chunks: string[]): Response => {
  let index = 0;
  const reader = {
    read: async () => {
      if (index >= chunks.length) {
        return { done: true, value: undefined };
      }
      const value = new TextEncoder().encode(chunks[index] ?? "");
      index += 1;
      return { done: false, value };
    },
    cancel: async () => undefined,
    releaseLock: () => undefined,
  };
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: { getReader: () => reader, cancel: async () => undefined },
    text: async () => chunks.join(""),
  } as unknown as Response;
};

const makeFetch = (handler: (url: string, init?: RequestInit) => Response | Promise<Response>) => {
  const fn = vi.fn((url: string, init?: RequestInit) => Promise.resolve(handler(url, init)));
  return { fn, fetchImpl: fn as unknown as FetchLike };
};

const sampleFeedIcs = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Test//Calendar//EN",
  "BEGIN:VEVENT",
  "UID:evt-1",
  "DTSTAMP:20260501T000000Z",
  "DTSTART:20260512T100000Z",
  "DTEND:20260512T103000Z",
  "SUMMARY:Standup",
  "LOCATION:Room 1",
  "DESCRIPTION:Daily\\, stand ",
  " up with a very long folded description line",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:evt-2",
  "DTSTART;VALUE=DATE:20260513",
  "DTEND;VALUE=DATE:20260515",
  "SUMMARY:Conference\\; all hands",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

describe("ICS generation", () => {
  it("escapes text, folds lines at 75 octets and uses CRLF", () => {
    expect(escapeIcsText("a\\b;c,d\ne\r\nf")).toBe("a\\\\b\\;c\\,d\\ne\\nf");
    const longAscii = `SUMMARY:${"a".repeat(200)}`;
    const folded = foldIcsLine(longAscii);
    expect(folded).toContain("\r\n ");
    const physicalLines = folded.split("\r\n");
    expect(physicalLines.length).toBeGreaterThan(1);
    for (const line of physicalLines) {
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
    }
    expect(physicalLines.map((line) => line.replace(/^ /, "")).join("")).toBe(longAscii);

    const cyrillic = `SUMMARY:${"Я".repeat(60)}`;
    const foldedCyrillic = foldIcsLine(cyrillic);
    for (const line of foldedCyrillic.split("\r\n")) {
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
    }
    expect(
      foldedCyrillic
        .split("\r\n")
        .map((line) => line.replace(/^ /, ""))
        .join(""),
    ).toBe(cyrillic);
  });

  it("builds VCALENDAR with all-day and timed VEVENTs", () => {
    const ics = buildICS(
      [
        {
          uid: "task:t1@kanset",
          start: new Date("2026-05-10T00:00:00.000Z"),
          end: new Date("2026-05-11T00:00:00.000Z"),
          allDay: true,
          summary: "KAN-1 All day, task",
          description: "Line 1\nLine 2; with comma, and slash \\",
          location: "Office",
        },
        {
          uid: "task:t2@kanset",
          start: new Date("2026-05-11T09:30:00.000Z"),
          end: new Date("2026-05-11T10:30:00.000Z"),
          allDay: false,
          summary: "KAN-2 Timed",
        },
      ],
      { now: new Date("2026-05-01T12:00:00.000Z"), calendarName: "KanSet tasks" },
    );
    expect(ics.endsWith("\r\n")).toBe(true);
    expect(ics.includes("\r\n")).toBe(true);
    expect(ics).toContain("BEGIN:VCALENDAR\r\n");
    expect(ics).toContain("X-WR-CALNAME:KanSet tasks\r\n");
    expect(ics).toContain("UID:task:t1@kanset\r\n");
    expect(ics).toContain("DTSTAMP:20260501T120000Z\r\n");
    expect(ics).toContain("DTSTART;VALUE=DATE:20260510\r\n");
    expect(ics).toContain("DTEND;VALUE=DATE:20260511\r\n");
    expect(ics).toContain("DTSTART:20260511T093000Z\r\n");
    expect(ics).toContain("DTEND:20260511T103000Z\r\n");
    expect(ics).toContain("SUMMARY:KAN-1 All day\\, task\r\n");
    expect(ics).toContain("DESCRIPTION:Line 1\\nLine 2\\; with comma\\, and slash \\\\\r\n");
    expect(ics).toContain("LOCATION:Office\r\n");
    for (const line of ics.split("\r\n")) {
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
    }
    expect(formatIcsDateUtc(new Date("2026-05-10T23:00:00.000Z"))).toBe("20260510");
    expect(formatIcsDateTimeUtc(new Date("2026-05-10T09:08:07.000Z"))).toBe("20260510T090807Z");

    const parsed = parseICS(ics);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      uid: "task:t1@kanset",
      title: "KAN-1 All day, task",
      start: "2026-05-10T00:00:00.000Z",
      end: "2026-05-11T00:00:00.000Z",
      allDay: true,
      location: "Office",
      description: "Line 1\nLine 2; with comma, and slash \\",
    });
    expect(parsed[1]).toMatchObject({
      uid: "task:t2@kanset",
      title: "KAN-2 Timed",
      start: "2026-05-11T09:30:00.000Z",
      end: "2026-05-11T10:30:00.000Z",
      allDay: false,
      description: null,
    });
  });

  it("parses folded, escaped, multiple VEVENTs, DURATION and invalid lines", () => {
    expect(isCalendarIcsText(sampleFeedIcs)).toBe(true);
    const parsed = parseICS(sampleFeedIcs);
    expect(parsed).toEqual([
      {
        uid: "evt-1",
        title: "Standup",
        description: "Daily, stand up with a very long folded description line",
        location: "Room 1",
        url: null,
        start: "2026-05-12T10:00:00.000Z",
        end: "2026-05-12T10:30:00.000Z",
        allDay: false,
      },
      {
        uid: "evt-2",
        title: "Conference; all hands",
        description: null,
        location: null,
        url: null,
        start: "2026-05-13T00:00:00.000Z",
        end: "2026-05-15T00:00:00.000Z",
        allDay: true,
      },
    ]);

    const extra = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "THIS LINE HAS NO COLON",
      "BEGIN:VEVENT",
      "UID:evt-duration",
      "DTSTART;TZID=Europe/Moscow:20260601T120000",
      "DURATION:PT1H30M",
      "SUMMARY:Floating TZID",
      "URL:https://example.com/event",
      "BEGIN:VALARM",
      "TRIGGER:-PT15M",
      "SUMMARY:Should be ignored",
      "END:VALARM",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:evt-no-summary",
      "DTSTART;VALUE=DATE:20260602",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:no-start",
      "SUMMARY:Missing start",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");
    const parsedExtra = parseICS(extra);
    expect(parsedExtra).toEqual([
      {
        uid: "evt-duration",
        title: "Floating TZID",
        description: null,
        location: null,
        url: "https://example.com/event",
        start: "2026-06-01T12:00:00.000Z",
        end: "2026-06-01T13:30:00.000Z",
        allDay: false,
      },
      {
        uid: "evt-no-summary",
        title: "Untitled",
        description: null,
        location: null,
        url: null,
        start: "2026-06-02T00:00:00.000Z",
        end: "2026-06-03T00:00:00.000Z",
        allDay: true,
      },
    ]);
    expect(parseICS("not a calendar")).toEqual([]);
    expect(parseICS("")).toEqual([]);
    expect(isCalendarIcsText("not a calendar")).toBe(false);
    expect(isCalendarIcsText("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n")).toBe(true);
    expect(
      isCalendarIcsText(
        [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "BEGIN:VEVENT",
          "UID:truncated-1",
          "DTSTART:20260512T100000Z",
          "END:VEVENT",
        ].join("\r\n"),
      ),
    ).toBe(false);
    const unclosedEvent = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:unclosed",
      "DTSTART:20260512T100000Z",
    ].join("\r\n");
    expect(isCalendarIcsText(unclosedEvent)).toBe(false);
    expect(isCalendarIcsText("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR\r\n")).toBe(false);
    expect(isCalendarIcsText("END:VCALENDAR\r\nBEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n")).toBe(false);
    const repeatedCalendar = "BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\nBEGIN:VCALENDAR\r\n";
    expect(isCalendarIcsText(repeatedCalendar)).toBe(false);
    expect(isCalendarIcsText("HTML\r\nBEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n")).toBe(false);
  });

  it("ignores invalid or huge DURATION without dropping valid events", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:huge-duration",
      "DTSTART:20260601T100000Z",
      "DURATION:P1000000000000000000D",
      "SUMMARY:Huge duration",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:invalid-duration",
      "DTSTART:20260602T100000Z",
      "DURATION:invalid",
      "SUMMARY:Invalid duration",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:valid-event",
      "DTSTART:20260603T100000Z",
      "DTEND:20260603T110000Z",
      "SUMMARY:Valid event",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    expect(isCalendarIcsText(ics)).toBe(true);
    expect(parseICS(ics)).toEqual([
      {
        uid: "huge-duration",
        title: "Huge duration",
        description: null,
        location: null,
        url: null,
        start: "2026-06-01T10:00:00.000Z",
        end: "2026-06-01T11:00:00.000Z",
        allDay: false,
      },
      {
        uid: "invalid-duration",
        title: "Invalid duration",
        description: null,
        location: null,
        url: null,
        start: "2026-06-02T10:00:00.000Z",
        end: "2026-06-02T11:00:00.000Z",
        allDay: false,
      },
      {
        uid: "valid-event",
        title: "Valid event",
        description: null,
        location: null,
        url: null,
        start: "2026-06-03T10:00:00.000Z",
        end: "2026-06-03T11:00:00.000Z",
        allDay: false,
      },
    ]);
  });
});

describe("safeFetchCalendar SSRF protections", () => {
  it("blocks loopback, private, link-local and metadata IP ranges", () => {
    const blocked = [
      "127.0.0.1",
      "127.5.5.5",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fe80::1",
      "fc00::1",
      "fd12:3456::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::ffff:169.254.169.254",
      "64:ff9b::7f00:1",
    ];
    for (const address of blocked) {
      expect(isBlockedCalendarIp(address), address).toBe(true);
    }
    const allowed = [
      "93.184.216.34",
      "8.8.8.8",
      "1.1.1.1",
      "172.32.0.1",
      "100.128.0.1",
      "2606:2800:220:1:248:1893:25c8:1946",
      "2001:4860:4860::8888",
    ];
    for (const address of allowed) {
      expect(isBlockedCalendarIp(address), address).toBe(false);
    }
    expect(isBlockedCalendarHostname("localhost")).toBe(true);
    expect(isBlockedCalendarHostname("sub.localhost")).toBe(true);
    expect(isBlockedCalendarHostname("metadata.google.internal")).toBe(true);
    expect(isBlockedCalendarHostname("intranet")).toBe(true);
    expect(isBlockedCalendarHostname("printer.local")).toBe(true);
    expect(isBlockedCalendarHostname("example.com")).toBe(false);
  });

  it("rejects localhost and literal private IPs without calling fetch", async () => {
    const fetchImpl = vi.fn(async () => mockResponse({}));
    await expect(
      safeFetchCalendar("http://localhost/cal.ics", { fetchImpl, lookupImpl: lookupPublic }),
    ).rejects.toMatchObject({ code: "blocked_host" });
    await expect(
      safeFetchCalendar("http://127.0.0.1/cal.ics", { fetchImpl, lookupImpl: lookupPublic }),
    ).rejects.toMatchObject({ code: "blocked_host" });
    await expect(
      safeFetchCalendar("http://[::1]/cal.ics", { fetchImpl, lookupImpl: lookupPublic }),
    ).rejects.toMatchObject({ code: "blocked_host" });
    await expect(
      safeFetchCalendar("http://169.254.169.254/latest/meta-data", {
        fetchImpl,
        lookupImpl: lookupPublic,
      }),
    ).rejects.toMatchObject({ code: "blocked_host" });
    await expect(
      safeFetchCalendar("ftp://example.com/cal.ics", { fetchImpl, lookupImpl: lookupPublic }),
    ).rejects.toMatchObject({ code: "invalid_url" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects DNS results that resolve to private or mixed addresses", async () => {
    const fetchImpl = vi.fn(async () => mockResponse({}));
    await expect(
      safeFetchCalendar("https://cal.example.com/feed.ics", {
        fetchImpl,
        lookupImpl: lookupMap({ "cal.example.com": "10.0.0.5" }),
      }),
    ).rejects.toMatchObject({ code: "blocked_host" });
    await expect(
      safeFetchCalendar("https://cal.example.com/feed.ics", {
        fetchImpl,
        lookupImpl: lookupMap({ "cal.example.com": ["93.184.216.34", "192.168.1.10"] }),
      }),
    ).rejects.toMatchObject({ code: "blocked_host" });
    await expect(
      safeFetchCalendar("https://cal.example.com/feed.ics", {
        fetchImpl,
        lookupImpl: lookupMap({ "cal.example.com": "::ffff:127.0.0.1" }),
      }),
    ).rejects.toMatchObject({ code: "blocked_host" });
    await expect(
      safeFetchCalendar("https://missing.example.com/feed.ics", {
        fetchImpl,
        lookupImpl: lookupMap({}),
      }),
    ).rejects.toMatchObject({ code: "dns_failed" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("validates each redirect hop and limits redirect count", async () => {
    const privateRedirect = makeFetch((url) => {
      if (url === "https://cal.example.com/start.ics") {
        return mockResponse({
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data" },
        });
      }
      return mockResponse({ body: sampleFeedIcs });
    });
    await expect(
      safeFetchCalendar("https://cal.example.com/start.ics", {
        fetchImpl: privateRedirect.fetchImpl,
        lookupImpl: lookupPublic,
      }),
    ).rejects.toMatchObject({ code: "blocked_host" });
    expect(privateRedirect.fn).toHaveBeenCalledTimes(1);

    const dnsRebinding = makeFetch((url) => {
      if (url === "https://public.example.com/start.ics") {
        return mockResponse({
          status: 302,
          headers: { location: "https://internal.example.com/secret.ics" },
        });
      }
      return mockResponse({ body: sampleFeedIcs });
    });
    await expect(
      safeFetchCalendar("https://public.example.com/start.ics", {
        fetchImpl: dnsRebinding.fetchImpl,
        lookupImpl: lookupMap({
          "public.example.com": "93.184.216.34",
          "internal.example.com": "10.0.0.8",
        }),
      }),
    ).rejects.toMatchObject({ code: "blocked_host" });
    expect(dnsRebinding.fn).toHaveBeenCalledTimes(1);

    let hop = 0;
    const loop = makeFetch(() => {
      hop += 1;
      return mockResponse({
        status: 302,
        headers: { location: `https://cal.example.com/hop-${hop}.ics` },
      });
    });
    await expect(
      safeFetchCalendar("https://cal.example.com/start.ics", {
        fetchImpl: loop.fetchImpl,
        lookupImpl: lookupPublic,
        maxRedirects: 2,
      }),
    ).rejects.toMatchObject({ code: "too_many_redirects" });
    expect(loop.fn).toHaveBeenCalledTimes(3);

    const single = makeFetch((url, init) => {
      if (url === "https://cal.example.com/start.ics") {
        expect(init?.redirect).toBe("manual");
        return mockResponse({
          status: 302,
          headers: { location: "/final.ics" },
        });
      }
      return mockResponse({ body: sampleFeedIcs });
    });
    const result = await safeFetchCalendar("https://cal.example.com/start.ics", {
      fetchImpl: single.fetchImpl,
      lookupImpl: lookupPublic,
    });
    expect(result).toBe(sampleFeedIcs);
    expect(single.fn).toHaveBeenCalledTimes(2);
  });

  it("pins connection to validated IP and blocks same-hostname DNS rebinding", async () => {
    const createMockReqRes = (
      statusCode: number,
      body: string,
      headers: Record<string, string>,
    ) => {
      const req = Object.assign(new EventEmitter(), {
        end: vi.fn(),
        destroy: vi.fn(),
      }) as unknown as ClientRequest;
      const stream = Readable.from(body.length > 0 ? [Buffer.from(body, "utf8")] : [], {
        objectMode: false,
      });
      const res = Object.assign(stream, {
        statusCode,
        headers,
      }) as unknown as IncomingMessage;
      return { req, res };
    };

    const captured: HttpsRequestOptions[] = [];
    const lookupCalls: string[] = [];
    let lookupCount = 0;
    const rebindingLookup: LookupLike = async (hostname) => {
      lookupCalls.push(hostname);
      lookupCount += 1;
      if (lookupCount === 1) {
        return [{ address: "93.184.216.34", family: 4 }];
      }
      return [{ address: "127.0.0.1", family: 4 }];
    };

    const pinnedReqImpl = vi.fn<CalendarRequestLike>((options, callback) => {
      captured.push(options);
      const { req, res } = createMockReqRes(200, sampleFeedIcs, {});
      queueMicrotask(() => {
        callback(res);
      });
      return req;
    });

    const text = await safeFetchCalendar("https://rebind.example.com:8443/feed.ics?a=1", {
      lookupImpl: rebindingLookup,
      requestImpl: pinnedReqImpl,
    });
    expect(text).toBe(sampleFeedIcs);
    expect(lookupCalls).toEqual(["rebind.example.com"]);
    expect(pinnedReqImpl).toHaveBeenCalledTimes(1);

    const requestOptions = captured[0];
    expect(requestOptions).toBeDefined();
    expect(requestOptions?.hostname).toBe("rebind.example.com");
    expect(requestOptions?.port).toBe(8443);
    expect(requestOptions?.path).toBe("/feed.ics?a=1");
    expect(requestOptions?.agent).toBe(false);
    expect(requestOptions?.servername).toBe("rebind.example.com");
    expect((requestOptions?.headers as Record<string, string>)?.Host).toBe(
      "rebind.example.com:8443",
    );

    const singleResult = await new Promise<unknown>((resolve, reject) => {
      requestOptions?.lookup?.("rebind.example.com", {}, (err, address, family) => {
        if (err) {
          reject(err);
          return;
        }
        resolve({ address, family });
      });
    });
    expect(singleResult).toEqual({ address: "93.184.216.34", family: 4 });

    const allResult = await new Promise<unknown>((resolve, reject) => {
      requestOptions?.lookup?.("rebind.example.com", { all: true }, (err, address) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(address);
      });
    });
    expect(allResult).toEqual([{ address: "93.184.216.34", family: 4 }]);
    expect(lookupCount).toBe(1);

    lookupCount = 0;
    const redirectReqImpl = vi.fn<CalendarRequestLike>((_options, callback) => {
      const { req, res } = createMockReqRes(302, "", {
        location: "https://rebind.example.com/next.ics",
      });
      queueMicrotask(() => {
        callback(res);
      });
      return req;
    });

    await expect(
      safeFetchCalendar("https://rebind.example.com/start.ics", {
        lookupImpl: rebindingLookup,
        requestImpl: redirectReqImpl,
      }),
    ).rejects.toMatchObject({ code: "blocked_host" });
    expect(lookupCount).toBe(2);
    expect(redirectReqImpl).toHaveBeenCalledTimes(1);
  });

  it("enforces timeout, size limits and hides provider details", async () => {
    const failing = makeFetch(() => {
      throw new Error("upstream secret http://internal");
    });
    let error: unknown;
    try {
      await safeFetchCalendar("https://cal.example.com/feed.ics", {
        fetchImpl: failing.fetchImpl,
        lookupImpl: lookupPublic,
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(CalendarFetchError);
    expect((error as CalendarFetchError).code).toBe("upstream_error");
    expect((error as CalendarFetchError).message).toBe("upstream_error");

    const serverError = makeFetch(() => mockResponse({ status: 500, body: "secret body" }));
    await expect(
      safeFetchCalendar("https://cal.example.com/feed.ics", {
        fetchImpl: serverError.fetchImpl,
        lookupImpl: lookupPublic,
      }),
    ).rejects.toMatchObject({ code: "upstream_error", message: "upstream_error" });

    const timeoutFetch: FetchLike = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const abort = () => {
          const abortError = new Error("aborted");
          abortError.name = "AbortError";
          reject(abortError);
        };
        if (signal?.aborted) {
          abort();
          return;
        }
        signal?.addEventListener("abort", abort);
      });
    await expect(
      safeFetchCalendar("https://cal.example.com/feed.ics", {
        fetchImpl: timeoutFetch,
        lookupImpl: lookupPublic,
        timeoutMs: 10,
      }),
    ).rejects.toMatchObject({ code: "timeout" });

    const neverCalledFetch = vi.fn(async () => mockResponse({}));
    const hungLookup: LookupLike = () => new Promise(() => undefined);
    await expect(
      safeFetchCalendar("https://cal.example.com/feed.ics", {
        fetchImpl: neverCalledFetch,
        lookupImpl: hungLookup,
        timeoutMs: 15,
      }),
    ).rejects.toMatchObject({ code: "timeout" });
    expect(neverCalledFetch).not.toHaveBeenCalled();

    const declaredLarge = makeFetch(() =>
      mockResponse({ body: "small", headers: { "content-length": "1000" } }),
    );
    await expect(
      safeFetchCalendar("https://cal.example.com/feed.ics", {
        fetchImpl: declaredLarge.fetchImpl,
        lookupImpl: lookupPublic,
        maxBytes: 100,
      }),
    ).rejects.toMatchObject({ code: "response_too_large" });

    const streamLarge = makeFetch(() => mockStreamResponse(["x".repeat(80), "y".repeat(80)]));
    await expect(
      safeFetchCalendar("https://cal.example.com/feed.ics", {
        fetchImpl: streamLarge.fetchImpl,
        lookupImpl: lookupPublic,
        maxBytes: 100,
      }),
    ).rejects.toMatchObject({ code: "response_too_large" });

    const streamOk = makeFetch(() => mockStreamResponse(["BEGIN:", "VCALENDAR"]));
    await expect(
      safeFetchCalendar("https://cal.example.com/feed.ics", {
        fetchImpl: streamOk.fetchImpl,
        lookupImpl: lookupPublic,
      }),
    ).resolves.toBe("BEGIN:VCALENDAR");
  });
});

describe("calendar feed tokens API", () => {
  it("creates, lists and revokes a token and serves the public task ICS feed", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const bob = await register(app, "bob@example.com", "Bob");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "Delivery",
      prefix: "DLV",
    });
    const roles = await listRoles(app, owner.token, project.id);
    await addProjectMember(
      app,
      owner.token,
      project.id,
      alice.id,
      roleByPreset(roles, "member").id,
    );

    const longTitle = `${"Very long task title with commas, semicolons; and detail ".repeat(3)}end`;
    const allDayTask = await createTask(app, owner.token, project.id, {
      title: 'Fix "quotes", commas; and\nnewline',
      description: "First line\nSecond line; with comma, slash \\",
      dueDate: "2026-05-10",
      address: "Main street 1",
    });
    const timedTask = await createTask(app, owner.token, project.id, {
      title: "Timed task",
      dueDate: "2026-05-11",
      dueTime: "09:30",
    });
    const foldedTask = await createTask(app, owner.token, project.id, {
      title: longTitle,
      dueDate: "2026-05-12",
    });
    const archivedTask = await createTask(app, owner.token, project.id, {
      title: "Archived task",
      dueDate: "2026-05-13",
    });
    db.prepare("UPDATE tasks SET archived_at = ? WHERE id = ?").run(
      "2026-05-02T00:00:00.000Z",
      archivedTask.id,
    );

    const unauth = await app.request("/api/calendar/feed-tokens");
    expect(unauth.status).toBe(401);

    const created = await createFeedToken(app, owner.token, { label: "  Laptop  " });
    expect(created.token).toMatchObject({
      userId: owner.id,
      label: "Laptop",
      revokedAt: null,
      lastUsedAt: null,
    });
    expect(created.plaintext.length).toBeGreaterThan(20);
    expect(created.feedUrl).toBe(`/api/calendar/feed/${created.plaintext}.ics`);
    const tokenJson = JSON.stringify(created.token);
    expect(tokenJson).not.toContain(created.plaintext);
    expect(tokenJson).not.toContain("hash");
    const stored = db
      .prepare("SELECT token_hash FROM calendar_feed_tokens WHERE id = ?")
      .get(created.token.id) as { token_hash: string };
    expect(stored.token_hash).toBe(createHash("sha256").update(created.plaintext).digest("hex"));
    expect(stored.token_hash).not.toBe(created.plaintext);

    const listRes = await app.request("/api/calendar/feed-tokens", {
      headers: authHeaders(owner.token),
    });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as CalendarFeedTokenListResponse;
    expect(list.tokens.map((token: CalendarFeedTokenDto) => token.id)).toEqual([created.token.id]);
    expect(JSON.stringify(list)).not.toContain(created.plaintext);

    const feedRes = await app.request(created.feedUrl);
    expect(feedRes.status).toBe(200);
    expect(feedRes.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(feedRes.headers.get("cache-control")).toBe("no-store");
    const ics = await feedRes.text();
    const unfoldedIcs = ics.replace(/\r\n /g, "");
    expect(ics).toContain("BEGIN:VCALENDAR\r\n");
    expect(ics).toContain(`UID:task:${allDayTask.id}@kanset\r\n`);
    expect(ics).toContain(`UID:task:${timedTask.id}@kanset\r\n`);
    expect(ics).toContain("DTSTART;VALUE=DATE:20260510\r\n");
    expect(ics).toContain("DTEND;VALUE=DATE:20260511\r\n");
    expect(ics).toContain("DTSTART:20260511T093000Z\r\n");
    expect(ics).toContain("DTEND:20260511T103000Z\r\n");
    const escapedAllDaySummary = escapeIcsText(
      `${allDayTask.humanId} Fix "quotes", commas; and\nnewline`,
    );
    expect(unfoldedIcs).toContain(`SUMMARY:${escapedAllDaySummary}\r\n`);
    const expectedDescription =
      "DESCRIPTION:First line\\nSecond line\\; with comma\\, slash \\\\\\n" +
      "Project: Delivery\r\n";
    expect(unfoldedIcs).toContain(expectedDescription);
    const escapedFoldedSummary = escapeIcsText(`${foldedTask.humanId} ${longTitle}`);
    expect(unfoldedIcs).toContain(`SUMMARY:${escapedFoldedSummary}\r\n`);
    expect(ics).toContain("\r\n ");
    expect(ics).not.toContain(archivedTask.id);
    for (const line of ics.split("\r\n")) {
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
    }
    expect(unfoldedIcs.includes("\\,")).toBe(true);
    expect(unfoldedIcs.includes("\\;")).toBe(true);
    expect(unfoldedIcs.includes("\\n")).toBe(true);

    const aliasRes = await app.request(`/api/calendar/feeds/${created.plaintext}.ics`);
    expect(aliasRes.status).toBe(200);
    expect(await aliasRes.text()).toBe(ics);

    const archivedIcs = await app.request(`${created.feedUrl}?includeArchived=1`);
    expect(archivedIcs.status).toBe(200);
    expect(await archivedIcs.text()).toContain(`UID:task:${archivedTask.id}@kanset`);
    const badFlag = await app.request(`${created.feedUrl}?includeArchived=maybe`);
    expect(badFlag.status).toBe(400);

    const lastUsed = db
      .prepare("SELECT last_used_at FROM calendar_feed_tokens WHERE id = ?")
      .get(created.token.id) as { last_used_at: string | null };
    expect(lastUsed.last_used_at).toBe("2026-05-01T00:00:00.000Z");

    const aliceCreate = await createFeedToken(app, alice.token, {});
    expect(aliceCreate.token.label).toBeNull();
    const aliceFeed = await app.request(aliceCreate.feedUrl);
    const aliceIcs = await aliceFeed.text();
    expect(aliceIcs).toContain(`UID:task:${allDayTask.id}@kanset`);

    const invalidToken = await app.request("/api/calendar/feed/not-a-valid-token-value.ics");
    expect(invalidToken.status).toBe(404);
    expect(await invalidToken.json()).toEqual({ error: "feed_not_found" });
    const shortToken = await app.request("/api/calendar/feed/short.ics");
    expect(shortToken.status).toBe(404);
    const noSuffix = await app.request(`/api/calendar/feed/${created.plaintext}`);
    expect(noSuffix.status).toBe(404);

    const revokeOther = await app.request(
      `/api/calendar/feed-tokens/${created.token.id}`,
      methodRequest("DELETE", bob.token),
    );
    expect(revokeOther.status).toBe(404);
    const revokeMissing = await app.request(
      "/api/calendar/feed-tokens/missing",
      methodRequest("DELETE", owner.token),
    );
    expect(revokeMissing.status).toBe(404);

    const revoked = await app.request(
      `/api/calendar/feed-tokens/${created.token.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(revoked.status).toBe(200);
    const revokedBody = (await revoked.json()) as { token: CalendarFeedTokenDto };
    expect(revokedBody.token.revokedAt).toBe("2026-05-01T00:00:00.000Z");
    const afterRevoke = await app.request(created.feedUrl);
    expect(afterRevoke.status).toBe(404);
    const revokeAgain = await app.request(
      `/api/calendar/feed-tokens/${created.token.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(revokeAgain.status).toBe(200);
    const stillValid = await app.request(aliceCreate.feedUrl);
    expect(stillValid.status).toBe(200);
  });

  it("respects visibility, own_only, archived flags and isolates personal workspaces by owner", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const own = await register(app, "own@example.com", "Own");
    const loner = await register(app, "loner@example.com", "Loner");
    const team = await createTeam(app, owner.token);
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    await addWorkspaceMember(app, owner.token, team.id, own.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "Shared",
      prefix: "SHR",
    });
    const secret = await createProject(app, owner.token, team.id, {
      name: "Secret",
      prefix: "SEC",
    });
    const roles = await listRoles(app, owner.token, project.id);
    await addProjectMember(
      app,
      owner.token,
      project.id,
      alice.id,
      roleByPreset(roles, "member").id,
    );
    const ownRole = await createRole(app, owner.token, project.id, {
      name: "Own task reader",
      flags: { view_project: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, own.id, ownRole.id);

    const ownerTask = await createTask(app, owner.token, project.id, {
      title: "Owner task",
      dueDate: "2026-06-01",
    });
    const ownAssigned = await createTask(app, owner.token, project.id, {
      title: "Assigned to own",
      dueDate: "2026-06-02",
      responsibleUserId: own.id,
    });
    const ownHidden = await createTask(app, owner.token, project.id, {
      title: "Hidden from own",
      dueDate: "2026-06-02",
    });
    const secretTask = await createTask(app, owner.token, secret.id, {
      title: "Secret task",
      dueDate: "2026-06-03",
    });
    const archivedTask = await createTask(app, owner.token, project.id, {
      title: "Archived shared task",
      dueDate: "2026-06-04",
    });
    db.prepare("UPDATE tasks SET archived_at = ? WHERE id = ?").run(
      "2026-05-02T00:00:00.000Z",
      archivedTask.id,
    );

    const personal = await getPersonalWorkspace(app, owner.token);
    db.prepare(
      "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('pp', ?, 'Personal', 'PER')",
    ).run(personal.id);
    db.prepare(
      "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, due_date, created_by) " +
        "VALUES ('pt', ?, 'pp', 'PER-1', 'Personal task', '2026-06-05', ?)",
    ).run(personal.id, owner.id);

    const ownerToken = await createFeedToken(app, owner.token, {});
    const ownerIcs = await (await app.request(ownerToken.feedUrl)).text();
    expect(ownerIcs).toContain(ownerTask.id);
    expect(ownerIcs).toContain(ownAssigned.id);
    expect(ownerIcs).toContain(ownHidden.id);
    expect(ownerIcs).toContain(secretTask.id);
    expect(ownerIcs).not.toContain(archivedTask.id);
    expect(ownerIcs).toContain("Personal task");
    expect(ownerIcs).toContain("PER-1");
    const ownerArchivedIcs = await (
      await app.request(`${ownerToken.feedUrl}?includeArchived=1`)
    ).text();
    expect(ownerArchivedIcs).toContain(archivedTask.id);

    const aliceToken = await createFeedToken(app, alice.token, {});
    const aliceIcs = await (await app.request(aliceToken.feedUrl)).text();
    expect(aliceIcs).toContain(ownerTask.id);
    expect(aliceIcs).toContain(ownAssigned.id);
    expect(aliceIcs).toContain(ownHidden.id);
    expect(aliceIcs).not.toContain(secretTask.id);
    expect(aliceIcs).not.toContain(archivedTask.id);
    expect(aliceIcs).not.toContain("Personal task");

    const ownToken = await createFeedToken(app, own.token, {});
    const ownIcs = await (await app.request(ownToken.feedUrl)).text();
    expect(ownIcs).toContain(ownAssigned.id);
    expect(ownIcs).not.toContain(ownerTask.id);
    expect(ownIcs).not.toContain(ownHidden.id);
    expect(ownIcs).not.toContain(secretTask.id);
    expect(ownIcs).not.toContain("Personal task");

    const lonerToken = await createFeedToken(app, loner.token, {});
    const lonerRes = await app.request(lonerToken.feedUrl);
    expect(lonerRes.status).toBe(200);
    const lonerIcs = await lonerRes.text();
    expect(lonerIcs).toContain("BEGIN:VCALENDAR");
    expect(lonerIcs).not.toContain("BEGIN:VEVENT");
  });

  it("enforces the feed token limit per user", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    for (let index = 0; index < CALENDAR_FEED_TOKENS_MAX_PER_USER; index += 1) {
      await createFeedToken(app, owner.token, { label: `Token ${index}` });
    }
    const overLimit = await app.request("/api/calendar/feed-tokens", jsonRequest({}, owner.token));
    expect(overLimit.status).toBe(409);
    expect(await overLimit.json()).toEqual({ error: "feed_token_limit_reached" });
  });
});

describe("calendar subscriptions API", () => {
  it("supports CRUD, ownership checks, validation and per-user limits", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const bob = await register(app, "bob@example.com", "Bob");

    const unauth = await app.request("/api/calendar/subscriptions");
    expect(unauth.status).toBe(401);

    const invalidName = await app.request(
      "/api/calendar/subscriptions",
      jsonRequest({ name: "  ", url: "https://example.com/cal.ics" }, owner.token),
    );
    expect(invalidName.status).toBe(400);
    const invalidUrl = await app.request(
      "/api/calendar/subscriptions",
      jsonRequest({ name: "Work", url: "ftp://example.com/cal.ics" }, owner.token),
    );
    expect(invalidUrl.status).toBe(400);
    const credentialsUrl = await app.request(
      "/api/calendar/subscriptions",
      jsonRequest({ name: "Work", url: "https://user:pass@example.com/cal.ics" }, owner.token),
    );
    expect(credentialsUrl.status).toBe(400);

    const subscription = await createSubscription(app, owner.token, {
      name: "  Work  ",
      url: " https://example.com/cal.ics ",
      color: " #336699 ",
    });
    expect(subscription).toMatchObject({
      userId: owner.id,
      name: "Work",
      url: "https://example.com/cal.ics",
      color: "#336699",
      enabled: true,
    });

    const duplicate = await app.request(
      "/api/calendar/subscriptions",
      jsonRequest({ name: "Dup", url: "https://example.com/cal.ics" }, owner.token),
    );
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ error: "subscription_url_taken" });

    const listRes = await app.request("/api/calendar/subscriptions", {
      headers: authHeaders(owner.token),
    });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as CalendarSubscriptionListResponse;
    expect(list.subscriptions).toEqual([subscription]);
    const bobListRes = await app.request("/api/calendar/subscriptions", {
      headers: authHeaders(bob.token),
    });
    expect(((await bobListRes.json()) as CalendarSubscriptionListResponse).subscriptions).toEqual(
      [],
    );

    const updateRes = await app.request(
      `/api/calendar/subscriptions/${subscription.id}`,
      methodRequest("PATCH", owner.token, {
        name: "Personal",
        url: "https://example.com/personal.ics",
        color: null,
        enabled: false,
      }),
    );
    expect(updateRes.status).toBe(200);
    const updated = (await updateRes.json()) as { subscription: CalendarSubscriptionDto };
    expect(updated.subscription).toMatchObject({
      name: "Personal",
      url: "https://example.com/personal.ics",
      color: null,
      enabled: false,
      createdAt: subscription.createdAt,
    });

    const foreignUpdate = await app.request(
      `/api/calendar/subscriptions/${subscription.id}`,
      methodRequest("PATCH", bob.token, { name: "Stolen" }),
    );
    expect(foreignUpdate.status).toBe(404);
    expect(await foreignUpdate.json()).toEqual({ error: "subscription_not_found" });
    const foreignDelete = await app.request(
      `/api/calendar/subscriptions/${subscription.id}`,
      methodRequest("DELETE", bob.token),
    );
    expect(foreignDelete.status).toBe(404);
    const foreignRefresh = await app.request(
      `/api/calendar/subscriptions/${subscription.id}/refresh`,
      methodRequest("POST", bob.token),
    );
    expect(foreignRefresh.status).toBe(404);

    const duplicatedUpdate = await createSubscription(app, owner.token, {
      name: "Second",
      url: "https://example.com/second.ics",
    });
    const conflict = await app.request(
      `/api/calendar/subscriptions/${duplicatedUpdate.id}`,
      methodRequest("PATCH", owner.token, { url: "https://example.com/personal.ics" }),
    );
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "subscription_url_taken" });

    const deleteRes = await app.request(
      `/api/calendar/subscriptions/${subscription.id}`,
      methodRequest("DELETE", owner.token),
    );
    expect(deleteRes.status).toBe(200);
    expect(await deleteRes.json()).toEqual({ ok: true });
    const afterDelete = await app.request(
      `/api/calendar/subscriptions/${subscription.id}`,
      methodRequest("PATCH", owner.token, { name: "Missing" }),
    );
    expect(afterDelete.status).toBe(404);

    for (let index = 0; index < CALENDAR_SUBSCRIPTIONS_MAX_PER_USER - 1; index += 1) {
      await createSubscription(app, owner.token, {
        name: `Sub ${index}`,
        url: `https://example.com/sub-${index}.ics`,
      });
    }
    const overLimit = await app.request(
      "/api/calendar/subscriptions",
      jsonRequest({ name: "One more", url: "https://example.com/limit.ics" }, owner.token),
    );
    expect(overLimit.status).toBe(409);
    expect(await overLimit.json()).toEqual({ error: "subscription_limit_reached" });
  });

  it("scopes guest write restrictions to the selected workspace", async () => {
    const { app } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const multi = await register(app, "multi@example.com", "Multi");
    const personal = await getPersonalWorkspace(app, multi.token);
    const teamMember = await createTeam(app, owner.token, "Member team");
    const teamGuest = await createTeam(app, owner.token, "Guest team");
    const privateTeam = await createTeam(app, owner.token, "Private team");
    await addWorkspaceMember(app, owner.token, teamMember.id, multi.id, "member");
    await addWorkspaceMember(app, owner.token, teamGuest.id, multi.id, "guest");

    const personalQuery = `?workspaceId=${personal.id}`;
    const memberQuery = `?workspaceId=${teamMember.id}`;
    const guestQuery = `?workspaceId=${teamGuest.id}`;

    const createdByMember = await app.request(
      `/api/calendar/feed-tokens${memberQuery}`,
      jsonRequest({ label: "Member" }, multi.token),
    );
    expect(createdByMember.status).toBe(201);
    const feedToken = ((await createdByMember.json()) as CreateCalendarFeedTokenResponse).token;

    const createdSubscription = await app.request(
      `/api/calendar/subscriptions${personalQuery}`,
      jsonRequest({ name: "Personal", url: "https://example.com/personal.ics" }, multi.token),
    );
    expect(createdSubscription.status).toBe(201);
    const subscription = (
      (await createdSubscription.json()) as { subscription: CalendarSubscriptionDto }
    ).subscription;

    const updated = await app.request(
      `/api/calendar/subscriptions/${subscription.id}${memberQuery}`,
      methodRequest("PATCH", multi.token, { enabled: false }),
    );
    expect(updated.status).toBe(200);

    const forbiddenWrites: [string, RequestInit][] = [
      [`/api/calendar/feed-tokens${guestQuery}`, jsonRequest({ label: "Guest" }, multi.token)],
      [
        `/api/calendar/feed-tokens/${feedToken.id}${guestQuery}`,
        methodRequest("DELETE", multi.token),
      ],
      [
        `/api/calendar/subscriptions${guestQuery}`,
        jsonRequest({ name: "Guest", url: "https://example.com/guest.ics" }, multi.token),
      ],
      [
        `/api/calendar/subscriptions/${subscription.id}${guestQuery}`,
        methodRequest("PATCH", multi.token, { enabled: true }),
      ],
      [
        `/api/calendar/subscriptions/${subscription.id}${guestQuery}`,
        methodRequest("DELETE", multi.token),
      ],
      [
        `/api/calendar/subscriptions/${subscription.id}/refresh${guestQuery}`,
        methodRequest("POST", multi.token),
      ],
    ];
    for (const [path, init] of forbiddenWrites) {
      const response = await app.request(path, init);
      expect(response.status, `${init.method ?? "GET"} ${path}`).toBe(403);
    }

    const outsider = await app.request(
      `/api/calendar/feed-tokens?workspaceId=${privateTeam.id}`,
      jsonRequest({ label: "Outsider" }, multi.token),
    );
    expect(outsider.status).toBe(404);

    const deleted = await app.request(
      `/api/calendar/subscriptions/${subscription.id}${personalQuery}`,
      methodRequest("DELETE", multi.token),
    );
    expect(deleted.status).toBe(200);
    const revoked = await app.request(
      `/api/calendar/feed-tokens/${feedToken.id}${memberQuery}`,
      methodRequest("DELETE", multi.token),
    );
    expect(revoked.status).toBe(200);
  });
});

describe("calendar events API", () => {
  it("returns due task events with range, workspace, project and own_only filters", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const alice = await register(app, "alice@example.com", "Alice");
    const own = await register(app, "own@example.com", "Own");
    const stranger = await register(app, "stranger@example.com", "Stranger");
    const team = await createTeam(app, owner.token, "Team");
    const team2 = await createTeam(app, owner.token, "Team 2");
    const strangerTeam = await createTeam(app, stranger.token, "Stranger team");
    await addWorkspaceMember(app, owner.token, team.id, alice.id);
    await addWorkspaceMember(app, owner.token, team.id, own.id);
    const project = await createProject(app, owner.token, team.id, {
      name: "Shared",
      prefix: "SHR",
    });
    const otherProject = await createProject(app, owner.token, team.id, {
      name: "Other",
      prefix: "OTH",
    });
    const roles = await listRoles(app, owner.token, project.id);
    await addProjectMember(
      app,
      owner.token,
      project.id,
      alice.id,
      roleByPreset(roles, "member").id,
    );
    const ownRole = await createRole(app, owner.token, project.id, {
      name: "Own reader",
      flags: { view_project: true },
      ownOnly: true,
    });
    await addProjectMember(app, owner.token, project.id, own.id, ownRole.id);
    const otherRoles = await listRoles(app, owner.token, otherProject.id);
    await addProjectMember(
      app,
      owner.token,
      otherProject.id,
      alice.id,
      roleByPreset(otherRoles, "member").id,
    );

    const allDayTask = await createTask(app, owner.token, project.id, {
      title: "All day task",
      description: "Task description",
      dueDate: "2026-05-10",
      address: "Office",
    });
    const timedTask = await createTask(app, owner.token, project.id, {
      title: "Timed task",
      dueDate: "2026-05-11",
      dueTime: "09:30",
    });
    const otherTask = await createTask(app, owner.token, otherProject.id, {
      title: "Other project task",
      dueDate: "2026-05-12",
    });
    db.prepare("UPDATE tasks SET completed_at = ? WHERE id = ?").run(
      "2026-05-12T00:00:00.000Z",
      timedTask.id,
    );
    const outOfRange = await createTask(app, owner.token, project.id, {
      title: "Out of range",
      dueDate: "2026-07-10",
    });
    const archivedTask = await createTask(app, owner.token, project.id, {
      title: "Archived task",
      dueDate: "2026-05-13",
    });
    db.prepare("UPDATE tasks SET archived_at = ? WHERE id = ?").run(
      "2026-05-02T00:00:00.000Z",
      archivedTask.id,
    );
    const otherTeamProject = await createProject(app, owner.token, team2.id, {
      name: "Second team",
      prefix: "TWO",
    });
    const otherTeamTask = await createTask(app, owner.token, otherTeamProject.id, {
      title: "Second team task",
      dueDate: "2026-05-14",
    });
    const strangerProject = await createProject(app, stranger.token, strangerTeam.id, {
      name: "Stranger",
      prefix: "STR",
    });
    const strangerTask = await createTask(app, stranger.token, strangerProject.id, {
      title: "Stranger task",
      dueDate: "2026-05-15",
    });
    const ownAssigned = await createTask(app, owner.token, project.id, {
      title: "Own assigned",
      dueDate: "2026-05-16",
      responsibleUserId: own.id,
    });
    const ownHidden = await createTask(app, owner.token, project.id, {
      title: "Own hidden",
      dueDate: "2026-05-16",
    });
    const personal = await getPersonalWorkspace(app, owner.token);
    db.prepare(
      "INSERT INTO projects (id, workspace_id, name, prefix) VALUES ('pp', ?, 'Personal', 'PER')",
    ).run(personal.id);
    db.prepare(
      "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, due_date, created_by) " +
        "VALUES ('pt', ?, 'pp', 'PER-1', 'Personal task', '2026-05-17', ?)",
    ).run(personal.id, owner.id);

    const unauth = await app.request("/api/calendar/events");
    expect(unauth.status).toBe(401);

    const defaultRes = await app.request("/api/calendar/events", {
      headers: authHeaders(owner.token),
    });
    expect(defaultRes.status).toBe(200);
    const defaultBody = (await defaultRes.json()) as CalendarEventsResponse;
    expect(defaultBody.from).toBe("2026-04-01");
    expect(defaultBody.to).toBe("2026-06-30");
    expect(defaultBody.events.map((event) => event.taskId)).toContain(allDayTask.id);
    expect(defaultBody.events.map((event) => event.taskId)).not.toContain(outOfRange.id);

    const res = await app.request("/api/calendar/events?from=2026-05-01&to=2026-05-31", {
      headers: authHeaders(owner.token),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as CalendarEventsResponse;
    expect(body.from).toBe("2026-05-01");
    expect(body.to).toBe("2026-05-31");
    expect(body.warnings).toEqual([]);
    const taskIds = body.events.map((event) => event.taskId);
    expect(taskIds).toContain(allDayTask.id);
    expect(taskIds).toContain(timedTask.id);
    expect(taskIds).toContain(otherTask.id);
    expect(taskIds).toContain(otherTeamTask.id);
    expect(taskIds).not.toContain(outOfRange.id);
    expect(taskIds).not.toContain(archivedTask.id);
    expect(taskIds).not.toContain(strangerTask.id);
    expect(body.events.map((event) => event.id)).toContain("task:pt");
    expect(body.events.map((event) => event.start)).toEqual(
      [...body.events.map((event) => event.start)].sort(),
    );

    const allDayEvent = body.events.find((event) => event.taskId === allDayTask.id);
    expect(body.events.find((event) => event.taskId === timedTask.id)?.completedAt).toBe(
      "2026-05-12T00:00:00.000Z",
    );
    expect(allDayEvent).toMatchObject({
      id: `task:${allDayTask.id}`,
      kind: "task",
      title: `${allDayTask.humanId} All day task`,
      start: "2026-05-10T00:00:00.000Z",
      end: "2026-05-11T00:00:00.000Z",
      allDay: true,
      description: "Task description",
      location: "Office",
      taskId: allDayTask.id,
      completedAt: null,
      projectId: project.id,
      workspaceId: team.id,
      subscriptionId: null,
      url: null,
    });
    const timedEvent = body.events.find((event) => event.taskId === timedTask.id);
    expect(timedEvent).toMatchObject({
      start: "2026-05-11T09:30:00.000Z",
      end: "2026-05-11T10:30:00.000Z",
      allDay: false,
    });

    const workspaceRes = await app.request(
      `/api/calendar/events?from=2026-05-01&to=2026-05-31&workspaceId=${team.id}`,
      { headers: authHeaders(owner.token) },
    );
    expect(workspaceRes.status).toBe(200);
    const workspaceBody = (await workspaceRes.json()) as CalendarEventsResponse;
    expect(workspaceBody.events.every((event) => event.workspaceId === team.id)).toBe(true);
    expect(workspaceBody.events.map((event) => event.taskId)).not.toContain(otherTeamTask.id);

    const secondTeamRes = await app.request(
      `/api/calendar/events?from=2026-05-01&to=2026-05-31&workspaceId=${team2.id}`,
      { headers: authHeaders(owner.token) },
    );
    expect(secondTeamRes.status).toBe(200);
    const secondTeamBody = (await secondTeamRes.json()) as CalendarEventsResponse;
    expect(secondTeamBody.events.map((event) => event.taskId)).toEqual([otherTeamTask.id]);

    const personalFilter = await app.request(
      `/api/calendar/events?from=2026-05-01&to=2026-05-31&workspaceId=${personal.id}`,
      { headers: authHeaders(owner.token) },
    );
    expect(personalFilter.status).toBe(200);
    const personalFilterBody = (await personalFilter.json()) as CalendarEventsResponse;
    expect(personalFilterBody.events.map((event) => event.taskId)).toEqual(["pt"]);

    const strangerPersonalFilter = await app.request(
      `/api/calendar/events?workspaceId=${personal.id}`,
      { headers: authHeaders(alice.token) },
    );
    expect(strangerPersonalFilter.status).toBe(404);
    expect(await strangerPersonalFilter.json()).toEqual({ error: "workspace_not_found" });
    const missingFilter = await app.request("/api/calendar/events?workspaceId=missing", {
      headers: authHeaders(owner.token),
    });
    expect(missingFilter.status).toBe(404);
    const strangerFilter = await app.request(
      `/api/calendar/events?workspaceId=${strangerTeam.id}`,
      { headers: authHeaders(owner.token) },
    );
    expect(strangerFilter.status).toBe(404);

    const projectRes = await app.request(
      `/api/calendar/events?from=2026-05-01&to=2026-05-31&projectIds=${project.id}`,
      { headers: authHeaders(owner.token) },
    );
    expect(projectRes.status).toBe(200);
    const projectBody = (await projectRes.json()) as CalendarEventsResponse;
    expect(projectBody.events.every((event) => event.projectId === project.id)).toBe(true);
    expect(projectBody.events.map((event) => event.taskId)).not.toContain(otherTask.id);

    const aliceRes = await app.request("/api/calendar/events?from=2026-05-01&to=2026-05-31", {
      headers: authHeaders(alice.token),
    });
    expect(aliceRes.status).toBe(200);
    const aliceBody = (await aliceRes.json()) as CalendarEventsResponse;
    const aliceTaskIds = aliceBody.events.map((event) => event.taskId);
    expect(aliceTaskIds).toContain(allDayTask.id);
    expect(aliceTaskIds).toContain(otherTask.id);
    expect(aliceTaskIds).not.toContain(otherTeamTask.id);
    expect(aliceTaskIds).not.toContain(strangerTask.id);

    const ownRes = await app.request("/api/calendar/events?from=2026-05-01&to=2026-05-31", {
      headers: authHeaders(own.token),
    });
    expect(ownRes.status).toBe(200);
    const ownBody = (await ownRes.json()) as CalendarEventsResponse;
    expect(ownBody.events.map((event) => event.taskId)).toEqual([ownAssigned.id]);
    expect(ownBody.events.map((event) => event.taskId)).not.toContain(ownHidden.id);

    const invalidFrom = await app.request("/api/calendar/events?from=not-a-date", {
      headers: authHeaders(owner.token),
    });
    expect(invalidFrom.status).toBe(400);
    const invalidTo = await app.request("/api/calendar/events?to=2026-02-30", {
      headers: authHeaders(owner.token),
    });
    expect(invalidTo.status).toBe(400);
    const reversed = await app.request("/api/calendar/events?from=2026-06-01&to=2026-05-01", {
      headers: authHeaders(owner.token),
    });
    expect(reversed.status).toBe(400);
    const invalidProjectIds = await app.request(
      `/api/calendar/events?projectIds=${Array.from({ length: 51 }, (_, index) => `p${index}`).join(
        ",",
      )}`,
      { headers: authHeaders(owner.token) },
    );
    expect(invalidProjectIds.status).toBe(400);
  });

  it("merges external ICS events and isolates failing or invalid subscriptions", async () => {
    const code = makeFetch((url) => {
      if (url === "https://good.example.com/cal.ics") {
        return mockResponse({
          body: sampleFeedIcs,
          headers: { "content-type": "text/calendar" },
        });
      }
      if (url === "https://bad.example.com/cal.ics") {
        return mockResponse({ status: 500, body: "secret-provider-detail" });
      }
      if (url === "https://truncated.example.com/cal.ics") {
        return mockResponse({
          body: [
            "BEGIN:VCALENDAR",
            "BEGIN:VEVENT",
            "UID:cut",
            "DTSTART:20260512T100000Z",
            "END:VEVENT",
          ].join("\r\n"),
        });
      }
      return mockResponse({ body: "this is not an ics file" });
    });
    const { app } = setup({ fetchImpl: code.fetchImpl, lookupImpl: lookupPublic });
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token);
    const project = await createProject(app, owner.token, team.id, {
      name: "Planning",
      prefix: "PLN",
    });
    const task = await createTask(app, owner.token, project.id, {
      title: "Plan sprint",
      dueDate: "2026-05-12",
      dueTime: "09:00",
    });
    const good = await createSubscription(app, owner.token, {
      name: "Good calendar",
      url: "https://good.example.com/cal.ics",
      color: "#336699",
    });
    const bad = await createSubscription(app, owner.token, {
      name: "Bad calendar",
      url: "https://bad.example.com/cal.ics",
    });
    const invalid = await createSubscription(app, owner.token, {
      name: "Invalid calendar",
      url: "https://invalid.example.com/cal.ics",
    });
    const truncated = await createSubscription(app, owner.token, {
      name: "Truncated calendar",
      url: "https://truncated.example.com/cal.ics",
    });

    const res = await app.request("/api/calendar/events?from=2026-05-01&to=2026-05-31", {
      headers: authHeaders(owner.token),
    });
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain("secret-provider-detail");
    const body = JSON.parse(raw) as CalendarEventsResponse;
    expect(body.warnings).toHaveLength(3);
    expect(body.warnings).toEqual(
      expect.arrayContaining([
        { subscriptionId: bad.id, code: "fetch_failed" },
        { subscriptionId: invalid.id, code: "invalid_feed" },
        { subscriptionId: truncated.id, code: "invalid_feed" },
      ]),
    );
    expect(body.events.map((event) => event.id)).toEqual([
      `task:${task.id}`,
      `external:${good.id}:evt-1`,
      `external:${good.id}:evt-2`,
    ]);
    expect(body.events[1]).toEqual({
      id: `external:${good.id}:evt-1`,
      kind: "external",
      title: "Standup",
      start: "2026-05-12T10:00:00.000Z",
      end: "2026-05-12T10:30:00.000Z",
      allDay: false,
      description: "Daily, stand up with a very long folded description line",
      location: "Room 1",
      taskId: null,
      projectId: null,
      workspaceId: null,
      subscriptionId: good.id,
      color: "#336699",
      url: null,
    });
    expect(body.events[2]).toMatchObject({
      id: `external:${good.id}:evt-2`,
      title: "Conference; all hands",
      start: "2026-05-13T00:00:00.000Z",
      end: "2026-05-15T00:00:00.000Z",
      allDay: true,
      subscriptionId: good.id,
      color: "#336699",
    });
  });

  it("caches subscription feeds with TTL, refresh and disabled filtering", async () => {
    let currentIcs = sampleFeedIcs;
    const calls: string[] = [];
    const code = makeFetch((url) => {
      calls.push(url);
      if (url.startsWith("https://fail.example.com/")) {
        return mockResponse({ status: 503, body: "secret-detail" });
      }
      return mockResponse({ body: currentIcs });
    });
    const { app, clock } = setup({ fetchImpl: code.fetchImpl, lookupImpl: lookupPublic });
    const owner = await register(app, "owner@example.com", "Owner");
    const subscription = await createSubscription(app, owner.token, {
      name: "Cached",
      url: "https://cache.example.com/cal.ics",
    });

    const first = await app.request("/api/calendar/events?from=2026-05-01&to=2026-05-31", {
      headers: authHeaders(owner.token),
    });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as CalendarEventsResponse;
    expect(firstBody.events).toHaveLength(2);
    expect(calls).toHaveLength(1);

    const second = await app.request("/api/calendar/events?from=2026-05-01&to=2026-05-31", {
      headers: authHeaders(owner.token),
    });
    expect(((await second.json()) as CalendarEventsResponse).events).toHaveLength(2);
    expect(calls).toHaveLength(1);

    clock.current = new Date("2026-05-01T00:11:00.000Z");
    const third = await app.request("/api/calendar/events?from=2026-05-01&to=2026-05-31", {
      headers: authHeaders(owner.token),
    });
    expect(third.status).toBe(200);
    expect(calls).toHaveLength(2);

    const forced = await app.request(
      "/api/calendar/events?from=2026-05-01&to=2026-05-31&refresh=1",
      { headers: authHeaders(owner.token) },
    );
    expect(forced.status).toBe(200);
    expect(calls).toHaveLength(3);

    const refreshRes = await app.request(
      `/api/calendar/subscriptions/${subscription.id}/refresh`,
      methodRequest("POST", owner.token),
    );
    expect(refreshRes.status).toBe(200);
    const refreshed = (await refreshRes.json()) as {
      subscriptionId: string;
      events: { id: string }[];
    };
    expect(refreshed.subscriptionId).toBe(subscription.id);
    expect(refreshed.events.map((event) => event.id)).toEqual([
      `external:${subscription.id}:evt-1`,
      `external:${subscription.id}:evt-2`,
    ]);
    expect(calls).toHaveLength(4);

    currentIcs = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:evt-new",
      "DTSTART:20260520T120000Z",
      "DTEND:20260520T130000Z",
      "SUMMARY:Updated",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const updatedUrl = await app.request(
      `/api/calendar/subscriptions/${subscription.id}`,
      methodRequest("PATCH", owner.token, { url: "https://updated.example.com/cal.ics" }),
    );
    expect(updatedUrl.status).toBe(200);
    const afterUrlChange = await app.request("/api/calendar/events?from=2026-05-01&to=2026-05-31", {
      headers: authHeaders(owner.token),
    });
    expect(afterUrlChange.status).toBe(200);
    expect(calls).toHaveLength(5);
    expect(calls[4]).toBe("https://updated.example.com/cal.ics");
    expect(((await afterUrlChange.json()) as CalendarEventsResponse).events[0]?.title).toBe(
      "Updated",
    );

    const disabled = await app.request(
      `/api/calendar/subscriptions/${subscription.id}`,
      methodRequest("PATCH", owner.token, { enabled: false }),
    );
    expect(disabled.status).toBe(200);
    const disabledEvents = await app.request("/api/calendar/events?from=2026-05-01&to=2026-05-31", {
      headers: authHeaders(owner.token),
    });
    expect(((await disabledEvents.json()) as CalendarEventsResponse).events).toEqual([]);
    expect(calls).toHaveLength(5);

    const failing = await createSubscription(app, owner.token, {
      name: "Failing",
      url: "https://fail.example.com/cal.ics",
    });
    const failRefresh = await app.request(
      `/api/calendar/subscriptions/${failing.id}/refresh`,
      methodRequest("POST", owner.token),
    );
    expect(failRefresh.status).toBe(502);
    const failText = await failRefresh.text();
    expect(JSON.parse(failText)).toEqual({ error: "calendar_fetch_failed" });
    expect(failText).not.toContain("secret-detail");
  });

  it("forwards injected requestImpl from CalendarService without network", async () => {
    const requestImpl = vi.fn<CalendarRequestLike>((_options, callback) => {
      const req = Object.assign(new EventEmitter(), {
        end: vi.fn(),
        destroy: vi.fn(),
      }) as unknown as ClientRequest;
      const stream = Readable.from([Buffer.from(sampleFeedIcs, "utf8")], { objectMode: false });
      const res = Object.assign(stream, {
        statusCode: 200,
        headers: { "content-type": "text/calendar" },
      }) as unknown as IncomingMessage;
      queueMicrotask(() => {
        callback(res);
      });
      return req;
    });
    const { app } = setup({ requestImpl, lookupImpl: lookupPublic });
    const owner = await register(app, "owner@example.com", "Owner");
    const subscription = await createSubscription(app, owner.token, {
      name: "Pinned",
      url: "https://pinned.example.com/cal.ics",
    });

    const res = await app.request("/api/calendar/events?from=2026-05-01&to=2026-05-31", {
      headers: authHeaders(owner.token),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as CalendarEventsResponse;
    expect(body.warnings).toEqual([]);
    expect(body.events.map((event) => event.id)).toEqual([
      `external:${subscription.id}:evt-1`,
      `external:${subscription.id}:evt-2`,
    ]);
    expect(requestImpl).toHaveBeenCalledTimes(1);
    expect(requestImpl.mock.calls[0]?.[0]).toMatchObject({
      hostname: "pinned.example.com",
      path: "/cal.ics",
      agent: false,
    });
  });

  it("prunes expired cache entries and evicts least-recently-used subscriptions", async () => {
    const calls: string[] = [];
    const code = makeFetch((url) => {
      calls.push(url);
      return mockResponse({ body: sampleFeedIcs });
    });
    const { app, db, clock } = setup({ fetchImpl: code.fetchImpl, lookupImpl: lookupPublic });
    const service = new CalendarService({
      db,
      now: () => clock.current,
      cacheTtlMs: 60_000,
      cacheMaxEntries: 2,
      fetchImpl: code.fetchImpl,
      lookupImpl: lookupPublic,
    });
    const u1 = await register(app, "u1@example.com", "User 1");
    const u2 = await register(app, "u2@example.com", "User 2");
    const u3 = await register(app, "u3@example.com", "User 3");
    const url1 = "https://sub1.example.com/cal.ics";
    const url2 = "https://sub2.example.com/cal.ics";
    const url3 = "https://sub3.example.com/cal.ics";
    await createSubscription(app, u1.token, { name: "Sub 1", url: url1 });
    await createSubscription(app, u2.token, { name: "Sub 2", url: url2 });
    await createSubscription(app, u3.token, { name: "Sub 3", url: url3 });
    const range = { from: "2026-05-01", to: "2026-05-31" };

    // Populate [u1, u2], touch u1 so order becomes [u2, u1], then insert u3 -> evicts u2.
    await service.listEvents(u1.id, range);
    await service.listEvents(u2.id, range);
    await service.listEvents(u1.id, range);
    await service.listEvents(u3.id, range);
    expect(calls).toEqual([url1, url2, url3]);

    // u1 is still cached; u2 was evicted and must be fetched again.
    await service.listEvents(u1.id, range);
    expect(calls).toHaveLength(3);
    await service.listEvents(u2.id, range);
    expect(calls).toEqual([url1, url2, url3, url2]);

    // Cache now holds [u1@60s, u2@60s]. At +30s, load u3 (expires at +90s), evicting u1.
    clock.current = new Date("2026-05-01T00:00:30.000Z");
    await service.listEvents(u3.id, range);
    expect(calls).toEqual([url1, url2, url3, url2, url3]);

    // Advance to +61s: u2 is expired, u3 is still valid. Loading u1 prunes expired u2
    // instead of evicting valid u3.
    clock.current = new Date("2026-05-01T00:01:01.000Z");
    await service.listEvents(u1.id, range);
    expect(calls).toEqual([url1, url2, url3, url2, url3, url1]);

    // u3 must still be served from cache; u2 must refetch since it expired.
    await service.listEvents(u3.id, range);
    expect(calls).toHaveLength(6);
    await service.listEvents(u2.id, range);
    expect(calls).toEqual([url1, url2, url3, url2, url3, url1, url2]);
  });

  it("filters tasks by due date boundaries instead of synthetic event overlap", async () => {
    const { app, db } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const team = await createTeam(app, owner.token, "Team");
    const project = await createProject(app, owner.token, team.id, {
      name: "Delivery",
      prefix: "DLV",
    });

    const yesterdayLate = await createTask(app, owner.token, project.id, {
      title: "Yesterday late",
      dueDate: "2026-05-10",
      dueTime: "23:30",
    });
    const todayStart = await createTask(app, owner.token, project.id, {
      title: "Today start",
      dueDate: "2026-05-11",
      dueTime: "00:00",
    });
    const tomorrowStart = await createTask(app, owner.token, project.id, {
      title: "Tomorrow start",
      dueDate: "2026-05-12",
      dueTime: "00:00",
    });
    const yesterdayAllDay = await createTask(app, owner.token, project.id, {
      title: "Yesterday all day",
      dueDate: "2026-05-10",
    });
    const todayAllDay = await createTask(app, owner.token, project.id, {
      title: "Today all day",
      dueDate: "2026-05-11",
    });
    db.prepare(
      "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, due_date, created_by) " +
        "VALUES ('tz-out', ?, ?, 'DLV-90', 'Offset before day', " +
        "'2026-05-11T01:30:00+03:00', ?)",
    ).run(team.id, project.id, owner.id);
    db.prepare(
      "INSERT INTO tasks (id, workspace_id, project_id, human_id, title, due_date, created_by) " +
        "VALUES ('tz-in', ?, ?, 'DLV-91', 'Offset inside day', " +
        "'2026-05-11T03:30:00+03:00', ?)",
    ).run(team.id, project.id, owner.id);

    const todayRes = await app.request("/api/calendar/events?from=2026-05-11&to=2026-05-11", {
      headers: authHeaders(owner.token),
    });
    expect(todayRes.status).toBe(200);
    const todayBody = (await todayRes.json()) as CalendarEventsResponse;
    const todayIds = todayBody.events.map((event) => event.id);
    expect(todayIds).toContain(`task:${todayStart.id}`);
    expect(todayIds).toContain(`task:${todayAllDay.id}`);
    expect(todayIds).toContain("task:tz-in");
    expect(todayIds).not.toContain(`task:${yesterdayLate.id}`);
    expect(todayIds).not.toContain(`task:${tomorrowStart.id}`);
    expect(todayIds).not.toContain(`task:${yesterdayAllDay.id}`);
    expect(todayIds).not.toContain("task:tz-out");

    const offsetQuery = new URLSearchParams({
      from: "2026-05-11T03:00:00+03:00",
      to: "2026-05-12T03:00:00+03:00",
    });
    const offsetRes = await app.request(`/api/calendar/events?${offsetQuery.toString()}`, {
      headers: authHeaders(owner.token),
    });
    expect(offsetRes.status).toBe(200);
    const offsetBody = (await offsetRes.json()) as CalendarEventsResponse;
    expect(offsetBody.events.map((event) => event.id).sort()).toEqual([...todayIds].sort());

    const yesterdayRes = await app.request("/api/calendar/events?from=2026-05-10&to=2026-05-10", {
      headers: authHeaders(owner.token),
    });
    expect(yesterdayRes.status).toBe(200);
    const yesterdayBody = (await yesterdayRes.json()) as CalendarEventsResponse;
    const yesterdayIds = yesterdayBody.events.map((event) => event.id);
    expect(yesterdayIds).toContain(`task:${yesterdayLate.id}`);
    expect(yesterdayIds).toContain(`task:${yesterdayAllDay.id}`);
    expect(yesterdayIds).toContain("task:tz-out");
    expect(yesterdayIds).not.toContain(`task:${todayStart.id}`);
    expect(yesterdayIds).not.toContain(`task:${todayAllDay.id}`);
    expect(yesterdayIds).not.toContain("task:tz-in");

    const partialRes = await app.request(
      "/api/calendar/events?from=2026-05-10T12:00:00.000Z&to=2026-05-10T13:00:00.000Z",
      { headers: authHeaders(owner.token) },
    );
    expect(partialRes.status).toBe(200);
    const partialIds = ((await partialRes.json()) as CalendarEventsResponse).events.map(
      (event) => event.id,
    );
    expect(partialIds).toContain(`task:${yesterdayAllDay.id}`);
    expect(partialIds).not.toContain(`task:${yesterdayLate.id}`);
    expect(partialIds).not.toContain(`task:${todayStart.id}`);
  });

  it("loads subscription feeds with bounded concurrency and stable results", async () => {
    const { app, db, clock } = setup();
    const owner = await register(app, "owner@example.com", "Owner");
    const limit = CALENDAR_SUBSCRIPTION_FETCH_CONCURRENCY;
    const total = limit * 2;
    for (let index = 0; index < total; index += 1) {
      await createSubscription(app, owner.token, {
        name: `Sub ${index}`,
        url: `https://sub-${index}.example.com/cal.ics`,
      });
    }
    const listRes = await app.request("/api/calendar/subscriptions", {
      headers: authHeaders(owner.token),
    });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as CalendarSubscriptionListResponse;

    const pending: PendingFetch[] = [];
    let active = 0;
    let maxActive = 0;
    const fetchImpl = vi.fn((url: string) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      return new Promise<Response>((resolve) => {
        pending.push({
          url,
          release: () => {
            active -= 1;
            if (url === "https://sub-1.example.com/cal.ics") {
              resolve(mockResponse({ status: 500, body: "secret-provider-detail" }));
              return;
            }
            if (url === "https://sub-2.example.com/cal.ics") {
              resolve(mockResponse({ body: "not an ics file" }));
              return;
            }
            const index = /sub-(\d+)/.exec(url)?.[1] ?? "";
            resolve(
              mockResponse({
                body: [
                  "BEGIN:VCALENDAR",
                  "VERSION:2.0",
                  "BEGIN:VEVENT",
                  `UID:evt-${index}`,
                  "DTSTART:20260510T100000Z",
                  "DTEND:20260510T103000Z",
                  `SUMMARY:Event ${index}`,
                  "END:VEVENT",
                  "END:VCALENDAR",
                ].join("\r\n"),
              }),
            );
          },
        });
      });
    });
    const service = new CalendarService({
      db,
      now: () => clock.current,
      fetchImpl: fetchImpl as unknown as FetchLike,
      lookupImpl: lookupPublic,
    });
    const waitForPending = async (expected: number): Promise<void> => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        if (pending.length >= expected) {
          return;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      throw new Error(`expected at least ${expected} pending fetches, saw ${pending.length}`);
    };

    const eventsPromise = service.listEvents(owner.id, { from: "2026-05-01", to: "2026-05-31" });
    await waitForPending(limit);
    expect(pending).toHaveLength(limit);
    expect(maxActive).toBe(limit);
    const firstBatch = pending.splice(0, pending.length);
    for (const item of [...firstBatch].reverse()) {
      item.release();
    }
    await waitForPending(limit);
    expect(pending).toHaveLength(limit);
    expect(maxActive).toBe(limit);
    const secondBatch = pending.splice(0, pending.length);
    for (const item of [...secondBatch].reverse()) {
      item.release();
    }
    const response = await eventsPromise;

    const failedUrls = new Map<string, "fetch_failed" | "invalid_feed">([
      ["https://sub-1.example.com/cal.ics", "fetch_failed"],
      ["https://sub-2.example.com/cal.ics", "invalid_feed"],
    ]);
    const expectedWarnings: CalendarSubscriptionWarningDto[] = [];
    const expectedEventIds: string[] = [];
    for (const subscription of list.subscriptions) {
      const code = failedUrls.get(subscription.url);
      if (code) {
        expectedWarnings.push({ subscriptionId: subscription.id, code });
        continue;
      }
      const eventIndex = /sub-(\d+)/.exec(subscription.url)?.[1] ?? "";
      expectedEventIds.push(`external:${subscription.id}:evt-${eventIndex}`);
    }
    expectedEventIds.sort((left, right) => left.localeCompare(right));
    expect(response.warnings).toEqual(expectedWarnings);
    expect(response.events.map((event) => event.id)).toEqual(expectedEventIds);
    expect(response.events).toHaveLength(total - 2);
    expect(response.events.map((event) => event.title)).not.toContain("Event 1");
    expect(response.events.map((event) => event.title)).not.toContain("Event 2");
    expect(JSON.stringify(response)).not.toContain("secret-provider-detail");
  });
});
