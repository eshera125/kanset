import type { SVGProps } from "react";

export const NAV_ICON_NAMES = [
  "my-tasks",
  "notes",
  "places",
  "calendar",
  "members",
  "summary",
  "columns",
  "board",
  "table",
  "filter",
  "sort",
  "group",
  "more",
  "bell",
  "plus",
  "arrow-right",
  "arrow-left",
  "expand",
  "folder",
  "priority",
  "user",
  "tag",
  "archive",
  "check",
  "star",
  "search",
  "menu",
  "chevron-left",
  "chevron-right",
  "close",
  "sun",
  "moon",
  "system",
  "grip",
  "palette",
] as const;

export type NavIconName = (typeof NAV_ICON_NAMES)[number];

interface NavIconProps extends Omit<SVGProps<SVGSVGElement>, "name"> {
  readonly name: NavIconName;
  readonly size?: number;
}

export function NavIcon({ name, size = 20, ...props }: NavIconProps) {
  const common: SVGProps<SVGSVGElement> = {
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    focusable: false,
    ...props,
  };
  switch (name) {
    case "my-tasks":
      return (
        <svg {...common}>
          <rect x="3.5" y="4" width="17" height="16" rx="3" />
          <path d="m8 12 2.5 2.5L16 9" />
        </svg>
      );
    case "notes":
      return (
        <svg {...common}>
          <path d="M6 3.5h8l4 4V20a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z" />
          <path d="M14 3.5V8h4M8.5 12h7M8.5 16h5" />
        </svg>
      );
    case "places":
      return (
        <svg {...common}>
          <path d="M12 21s6.5-5.4 6.5-11A6.5 6.5 0 0 0 5.5 10c0 5.6 6.5 11 6.5 11Z" />
          <circle cx="12" cy="10" r="2.2" />
        </svg>
      );
    case "calendar":
      return (
        <svg {...common}>
          <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
          <path d="M8 3v4M16 3v4M3.5 10h17" />
        </svg>
      );
    case "members":
      return (
        <svg {...common}>
          <circle cx="9" cy="8" r="3" />
          <path d="M3.5 20c.6-3.1 2.8-5 5.5-5s4.9 1.9 5.5 5" />
          <path d="M16 5.3a3 3 0 0 1 0 5.4M17 15c2 .6 3.3 2.3 3.6 5" />
        </svg>
      );
    case "summary":
      return (
        <svg {...common}>
          <rect x="3.5" y="4" width="17" height="16" rx="2.5" />
          <path d="M9.5 4v16M15 4v16" />
        </svg>
      );
    case "columns":
      return (
        <svg {...common}>
          <rect x="3.5" y="4" width="17" height="16" rx="2.5" />
          <path d="M4 9.5h16M10 9.5V20" />
        </svg>
      );
    case "board":
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="4.5" height="15" rx="1.2" />
          <rect x="9.75" y="4.5" width="4.5" height="10.5" rx="1.2" />
          <rect x="16" y="4.5" width="4.5" height="13" rx="1.2" />
        </svg>
      );
    case "table":
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
          <path d="M3.5 9.5h17M3.5 14.5h17M10 9.5v10" />
        </svg>
      );
    case "filter":
      return (
        <svg {...common}>
          <path d="M3.5 5.5h17l-6.5 7.2v5l-4 1.8v-6.8L3.5 5.5Z" />
        </svg>
      );
    case "sort":
      return (
        <svg {...common}>
          <path d="M7.5 4.5v15m0 0-3-3m3 3 3-3M16.5 19.5v-15m0 0-3 3m3-3 3 3" />
        </svg>
      );
    case "group":
      return (
        <svg {...common}>
          <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
          <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
          <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
          <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
        </svg>
      );
    case "more":
      return (
        <svg {...common}>
          <circle cx="6" cy="12" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
          <circle cx="18" cy="12" r="1.3" fill="currentColor" stroke="none" />
        </svg>
      );
    case "bell":
      return (
        <svg {...common}>
          <path d="M18 9.5a6 6 0 1 0-12 0c0 5-2 6.5-2 6.5h16s-2-1.5-2-6.5Z" />
          <path d="M10.3 19.5a2 2 0 0 0 3.4 0" />
        </svg>
      );
    case "plus":
      return (
        <svg {...common}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      );
    case "arrow-right":
      return (
        <svg {...common}>
          <path d="M5 12h14M13.5 6.5 19 12l-5.5 5.5" />
        </svg>
      );
    case "arrow-left":
      return (
        <svg {...common}>
          <path d="M19 12H5M10.5 6.5 5 12l5.5 5.5" />
        </svg>
      );
    case "expand":
      return (
        <svg {...common}>
          <path d="M14.5 4H20v5.5M20 4l-6 6M9.5 20H4v-5.5M4 20l6-6" />
        </svg>
      );
    case "folder":
      return (
        <svg {...common}>
          <path d="M3.5 6.5a2 2 0 0 1 2-2h4.2l2 2h6.8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11Z" />
        </svg>
      );
    case "priority":
      return (
        <svg {...common}>
          <path d="M5.5 3.5v17M5.5 4.5h12l-2.2 4 2.2 4h-12" />
        </svg>
      );
    case "user":
      return (
        <svg {...common}>
          <circle cx="12" cy="8" r="3.5" />
          <path d="M5 19.5c.8-3.2 3.6-5 7-5s6.2 1.8 7 5" />
        </svg>
      );
    case "tag":
      return (
        <svg {...common}>
          <path d="M4 12.5V4.5h8l8 8-8 8-8-8Z" />
          <circle cx="8.5" cy="8.5" r="1.1" fill="currentColor" stroke="none" />
        </svg>
      );
    case "archive":
      return (
        <svg {...common}>
          <rect x="3.5" y="4.5" width="17" height="4" rx="1" />
          <path d="M5 8.5v10a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-10M9.5 13h5" />
        </svg>
      );
    case "check":
      return (
        <svg {...common}>
          <path d="m5 12.5 4.5 4.5L19 7.5" />
        </svg>
      );
    case "star":
      return (
        <svg {...common}>
          <path d="m12 3.5 2.6 5.4 6 .8-4.3 4.2 1 6-5.3-2.8L6.7 19.9l1-6-4.3-4.2 6-.8L12 3.5Z" />
        </svg>
      );
    case "search":
      return (
        <svg {...common}>
          <circle cx="11" cy="11" r="6.5" />
          <path d="m16 16 4.5 4.5" />
        </svg>
      );
    case "menu":
      return (
        <svg {...common}>
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      );
    case "chevron-left":
      return (
        <svg {...common}>
          <path d="m14.5 6-6 6 6 6" />
        </svg>
      );
    case "chevron-right":
      return (
        <svg {...common}>
          <path d="m9.5 6 6 6-6 6" />
        </svg>
      );
    case "close":
      return (
        <svg {...common}>
          <path d="m6 6 12 12M18 6 6 18" />
        </svg>
      );
    case "sun":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2.5v2.5M12 19v2.5M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M2.5 12H5M19 12h2.5M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" />
        </svg>
      );
    case "moon":
      return (
        <svg {...common}>
          <path d="M20 14.5A8 8 0 0 1 9.5 4 8.2 8.2 0 1 0 20 14.5Z" />
        </svg>
      );
    case "system":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8" />
          <path d="M12 4a8 8 0 0 1 0 16Z" fill="currentColor" stroke="none" />
        </svg>
      );
    case "grip":
      return (
        <svg {...common}>
          <circle cx="9" cy="6" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="15" cy="6" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="9" cy="12" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="15" cy="12" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="9" cy="18" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="15" cy="18" r="1.4" fill="currentColor" stroke="none" />
        </svg>
      );
    case "palette":
      return (
        <svg {...common}>
          <path d="M12 3.5a8.5 8.5 0 1 0 0 17h1.4a2.1 2.1 0 0 0 1.4-3.7 1.8 1.8 0 0 1 1.2-3.1h1.5A3.5 3.5 0 0 0 21 10.2C21 6.5 17 3.5 12 3.5Z" />
          <circle cx="8" cy="10" r="1" fill="currentColor" stroke="none" />
          <circle cx="11.5" cy="7.5" r="1" fill="currentColor" stroke="none" />
          <circle cx="15.5" cy="9" r="1" fill="currentColor" stroke="none" />
          <circle cx="8.5" cy="14" r="1" fill="currentColor" stroke="none" />
        </svg>
      );
  }
}
