import { APP_NAME } from "@kanset/shared";

const ICS_LINE_OCTET_LIMIT = 75;

export interface IcsCalendarEvent {
  readonly uid: string;
  readonly start: Date;
  readonly end: Date;
  readonly allDay: boolean;
  readonly summary: string;
  readonly description?: string | null;
  readonly location?: string | null;
  readonly url?: string | null;
}

export interface BuildIcsOptions {
  readonly productId?: string;
  readonly calendarName?: string;
  readonly now?: Date;
}

export interface ParsedCalendarEvent {
  readonly uid: string | null;
  readonly title: string;
  readonly description: string | null;
  readonly location: string | null;
  readonly url: string | null;
  readonly start: string;
  readonly end: string;
  readonly allDay: boolean;
}

export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n/g, "\\n")
    .replace(/\r/g, "\\n")
    .replace(/\n/g, "\\n");
}

export function foldIcsLine(line: string): string {
  if (Buffer.byteLength(line, "utf8") <= ICS_LINE_OCTET_LIMIT) {
    return line;
  }
  const segments: string[] = [];
  let current = "";
  let currentBytes = 0;
  let maxBytes = ICS_LINE_OCTET_LIMIT;
  for (const char of line) {
    const charBytes = Buffer.byteLength(char, "utf8");
    if (currentBytes + charBytes > maxBytes && current.length > 0) {
      segments.push(current);
      current = char;
      currentBytes = charBytes;
      maxBytes = ICS_LINE_OCTET_LIMIT - 1;
    } else {
      current += char;
      currentBytes += charBytes;
    }
  }
  segments.push(current);
  return segments.join("\r\n ");
}

const pad = (value: number, length = 2): string => String(value).padStart(length, "0");

export function formatIcsDateTimeUtc(date: Date): string {
  return (
    `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

export function formatIcsDateUtc(date: Date): string {
  return `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;
}

export function buildICS(
  events: readonly IcsCalendarEvent[],
  options: BuildIcsOptions = {},
): string {
  const now = options.now ?? new Date();
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${options.productId ?? `-//${APP_NAME}//KanSet Calendar//EN`}`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
  ];
  if (options.calendarName) {
    lines.push(`X-WR-CALNAME:${escapeIcsText(options.calendarName)}`);
  }
  const dtstamp = formatIcsDateTimeUtc(now);
  for (const event of events) {
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${escapeIcsText(event.uid)}`);
    lines.push(`DTSTAMP:${dtstamp}`);
    if (event.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${formatIcsDateUtc(event.start)}`);
      lines.push(`DTEND;VALUE=DATE:${formatIcsDateUtc(event.end)}`);
    } else {
      lines.push(`DTSTART:${formatIcsDateTimeUtc(event.start)}`);
      lines.push(`DTEND:${formatIcsDateTimeUtc(event.end)}`);
    }
    lines.push(`SUMMARY:${escapeIcsText(event.summary)}`);
    if (event.description) {
      lines.push(`DESCRIPTION:${escapeIcsText(event.description)}`);
    }
    if (event.location) {
      lines.push(`LOCATION:${escapeIcsText(event.location)}`);
    }
    if (event.url) {
      lines.push(`URL:${event.url}`);
    }
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return `${lines.map((line) => foldIcsLine(line)).join("\r\n")}\r\n`;
}

const unescapeIcsText = (value: string): string => {
  let result = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value.charAt(index);
    if (char !== "\\") {
      result += char;
      continue;
    }
    const next = value[index + 1];
    if (next === undefined) {
      result += "\\";
      continue;
    }
    index += 1;
    if (next === "n" || next === "N") {
      result += "\n";
    } else if (next === "," || next === ";" || next === "\\") {
      result += next;
    } else {
      result += next;
    }
  }
  return result;
};

interface ContentLine {
  readonly name: string;
  readonly params: Readonly<Record<string, string>>;
  readonly value: string;
}

const parseContentLine = (line: string): ContentLine | null => {
  let inQuotes = false;
  let colonIndex = -1;
  for (let index = 0; index < line.length; index += 1) {
    const char = line.charAt(index);
    if (char === '"') {
      inQuotes = !inQuotes;
    } else if (char === ":" && !inQuotes) {
      colonIndex = index;
      break;
    }
  }
  if (colonIndex <= 0) {
    return null;
  }
  const head = line.slice(0, colonIndex);
  const value = line.slice(colonIndex + 1);
  const parts: string[] = [];
  let current = "";
  inQuotes = false;
  for (const char of head) {
    if (char === '"') {
      inQuotes = !inQuotes;
      current += char;
    } else if (char === ";" && !inQuotes) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  const name = (parts[0] ?? "").trim().toUpperCase();
  if (name.length === 0) {
    return null;
  }
  const params: Record<string, string> = {};
  for (const part of parts.slice(1)) {
    const equals = part.indexOf("=");
    if (equals <= 0) {
      continue;
    }
    const key = part.slice(0, equals).trim().toUpperCase();
    let paramValue = part.slice(equals + 1).trim();
    if (paramValue.startsWith('"') && paramValue.endsWith('"') && paramValue.length >= 2) {
      paramValue = paramValue.slice(1, -1);
    }
    if (key.length > 0) {
      params[key] = paramValue;
    }
  }
  return { name, params, value };
};

const unfoldIcsLines = (text: string): string[] => {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const unfolded: string[] = [];
  for (const rawLine of normalized.split("\n")) {
    const lastIndex = unfolded.length - 1;
    const lastLine = lastIndex >= 0 ? unfolded[lastIndex] : undefined;
    if ((rawLine.startsWith(" ") || rawLine.startsWith("\t")) && lastLine !== undefined) {
      unfolded[lastIndex] = lastLine + rawLine.slice(1);
    } else {
      unfolded.push(rawLine);
    }
  }
  return unfolded;
};

export function isCalendarIcsText(text: string): boolean {
  if (typeof text !== "string" || text.length === 0) {
    return false;
  }
  const stack: string[] = [];
  let calendarCount = 0;
  for (const line of unfoldIcsLines(text)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const parsed = parseContentLine(line);
    if (!parsed) {
      if (stack.length === 0) {
        return false;
      }
      continue;
    }
    if (parsed.name === "BEGIN") {
      const component = parsed.value.trim().toUpperCase();
      if (component.length === 0) {
        return false;
      }
      if (stack.length === 0) {
        if (component !== "VCALENDAR") {
          return false;
        }
      } else if (component === "VCALENDAR") {
        return false;
      }
      stack.push(component);
      continue;
    }
    if (parsed.name === "END") {
      const component = parsed.value.trim().toUpperCase();
      if (stack.length === 0 || stack[stack.length - 1] !== component) {
        return false;
      }
      stack.pop();
      if (component === "VCALENDAR") {
        calendarCount += 1;
      }
      continue;
    }
    if (stack.length === 0) {
      return false;
    }
  }
  return calendarCount > 0 && stack.length === 0;
}

interface ParsedIcsDate {
  readonly date: Date;
  readonly allDay: boolean;
}

const parseIcsDate = (value: string): ParsedIcsDate | null => {
  const trimmed = value.trim();
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null;
    }
    return { date, allDay: true };
  }
  const dateTime = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?Z?$/.exec(trimmed);
  if (dateTime) {
    const year = Number(dateTime[1]);
    const month = Number(dateTime[2]);
    const day = Number(dateTime[3]);
    const hour = Number(dateTime[4]);
    const minute = Number(dateTime[5]);
    const second = Number(dateTime[6] ?? "0");
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) {
      return null;
    }
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null;
    }
    return { date, allDay: false };
  }
  return null;
};

const parseIcsDuration = (value: string): number | null => {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    value.trim(),
  );
  if (!match) {
    return null;
  }
  const weeks = Number(match[2] ?? "0");
  const days = Number(match[3] ?? "0");
  const hours = Number(match[4] ?? "0");
  const minutes = Number(match[5] ?? "0");
  const seconds = Number(match[6] ?? "0");
  if (
    match[2] === undefined &&
    match[3] === undefined &&
    match[4] === undefined &&
    match[5] === undefined &&
    match[6] === undefined
  ) {
    return null;
  }
  const total =
    weeks * 7 * 86_400_000 +
    days * 86_400_000 +
    hours * 3_600_000 +
    minutes * 60_000 +
    seconds * 1000;
  return match[1] === "-" ? -total : total;
};

const buildParsedEvent = (props: Map<string, ContentLine>): ParsedCalendarEvent | null => {
  const dtstart = props.get("DTSTART");
  if (!dtstart) {
    return null;
  }
  const start = parseIcsDate(dtstart.value);
  if (!start) {
    return null;
  }
  const defaultDurationMs = start.allDay ? 86_400_000 : 3_600_000;
  const fallbackEnd = (): Date => new Date(start.date.getTime() + defaultDurationMs);
  const dtend = props.get("DTEND");
  const duration = props.get("DURATION");
  let endDate = fallbackEnd();
  let endAllDay = start.allDay;
  if (dtend) {
    const parsedEnd = parseIcsDate(dtend.value);
    if (parsedEnd) {
      endDate = parsedEnd.date;
      endAllDay = start.allDay && parsedEnd.allDay;
    }
  } else if (duration) {
    const durationMs = parseIcsDuration(duration.value);
    if (durationMs !== null && Number.isFinite(durationMs) && durationMs > 0) {
      const candidate = new Date(start.date.getTime() + durationMs);
      if (Number.isFinite(candidate.getTime())) {
        endDate = candidate;
      }
    }
  }
  if (!Number.isFinite(endDate.getTime()) || endDate.getTime() <= start.date.getTime()) {
    endDate = fallbackEnd();
    endAllDay = start.allDay;
  }
  const summary = props.get("SUMMARY");
  const description = props.get("DESCRIPTION");
  const location = props.get("LOCATION");
  const url = props.get("URL");
  const uid = props.get("UID");
  return {
    uid: uid ? unescapeIcsText(uid.value).trim() || null : null,
    title: summary ? unescapeIcsText(summary.value).trim() || "Untitled" : "Untitled",
    description: description ? unescapeIcsText(description.value) : null,
    location: location ? unescapeIcsText(location.value) : null,
    url: url ? url.value.trim() || null : null,
    start: start.date.toISOString(),
    end: endDate.toISOString(),
    allDay: endAllDay,
  };
};

export function parseICS(text: string): ParsedCalendarEvent[] {
  if (typeof text !== "string" || text.length === 0) {
    return [];
  }
  const unfolded = unfoldIcsLines(text);
  const events: ParsedCalendarEvent[] = [];
  let current: Map<string, ContentLine> | null = null;
  let inAlarm = false;
  for (const line of unfolded) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const parsed = parseContentLine(line);
    if (!parsed) {
      continue;
    }
    if (parsed.name === "BEGIN") {
      const component = parsed.value.trim().toUpperCase();
      if (component === "VEVENT") {
        current = new Map();
        inAlarm = false;
      } else if (component === "VALARM" && current) {
        inAlarm = true;
      }
      continue;
    }
    if (parsed.name === "END") {
      const component = parsed.value.trim().toUpperCase();
      if (component === "VALARM") {
        inAlarm = false;
      } else if (component === "VEVENT" && current) {
        const event = buildParsedEvent(current);
        if (event) {
          events.push(event);
        }
        current = null;
        inAlarm = false;
      }
      continue;
    }
    if (!current || inAlarm) {
      continue;
    }
    if (
      parsed.name === "UID" ||
      parsed.name === "SUMMARY" ||
      parsed.name === "DESCRIPTION" ||
      parsed.name === "LOCATION" ||
      parsed.name === "DTSTART" ||
      parsed.name === "DTEND" ||
      parsed.name === "DURATION" ||
      parsed.name === "URL"
    ) {
      current.set(parsed.name, parsed);
    }
  }
  return events;
}
