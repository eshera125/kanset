import type { SVGProps } from "react";

export type NavIconName =
  | "my-tasks"
  | "notes"
  | "places"
  | "calendar"
  | "members"
  | "summary"
  | "columns"
  | "search"
  | "menu"
  | "chevron-left"
  | "chevron-right"
  | "close";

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
  }
}
