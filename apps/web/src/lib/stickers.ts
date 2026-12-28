export const STICKER_ICONS = [
  "⭐",
  "🔥",
  "✅",
  "🚀",
  "💡",
  "⚡",
  "📌",
  "🎯",
  "🛡️",
  "❤️",
  "⚠️",
  "🐛",
  "📅",
  "💰",
  "👀",
  "🧩",
  "🧪",
  "📣",
  "🏆",
  "❄️",
  "☀️",
  "🌙",
  "🔔",
  "📎",
  "🧠",
  "🛠️",
  "🎁",
  "👍",
  "😀",
  "🤝",
  "⏳",
  "🚧",
] as const;

export const STICKER_COLORS = [
  "#ef4444",
  "#f97316",
  "#f59e0b",
  "#eab308",
  "#84cc16",
  "#22c55e",
  "#10b981",
  "#14b8a6",
  "#06b6d4",
  "#3b82f6",
  "#6366f1",
  "#8b5cf6",
  "#a855f7",
  "#d946ef",
  "#ec4899",
  "#f43f5e",
  "#64748b",
  "#0ea5e9",
] as const;

export const DEFAULT_STICKER_ICON = "⭐";
export const DEFAULT_STICKER_COLOR = "#3b82f6";

export interface StickerChipStyle {
  borderColor?: string;
  color?: string;
  backgroundColor?: string;
}

export const colorWithAlpha = (color: string | null | undefined, alpha: number): string | null => {
  if (!color) {
    return null;
  }
  const trimmed = color.trim();
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
  if (!match) {
    return null;
  }
  const raw = match[1];
  if (!raw) {
    return null;
  }
  const hex =
    raw.length === 3
      ? raw
          .split("")
          .map((char) => `${char}${char}`)
          .join("")
      : raw;
  const value = Number.parseInt(hex, 16);
  const red = (value >> 16) & 255;
  const green = (value >> 8) & 255;
  const blue = value & 255;
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
};

export const stickerChipStyle = (color: string | null | undefined): StickerChipStyle => {
  if (!color) {
    return {};
  }
  const background = colorWithAlpha(color, 0.14);
  return {
    borderColor: color,
    color,
    ...(background ? { backgroundColor: background } : {}),
  };
};

export const nextStickerName = (existingNames: readonly string[], sourceName: string): string => {
  const normalized = new Set(existingNames.map((name) => name.trim().toLowerCase()));
  const suffix = " (копия)";
  let candidate = `${sourceName.trim()}${suffix}`;
  let index = 2;
  while (normalized.has(candidate.toLowerCase())) {
    candidate = `${sourceName.trim()}${suffix.replace(")", ` ${index})`)}`;
    index += 1;
  }
  return candidate;
};
