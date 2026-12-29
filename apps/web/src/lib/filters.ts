import type { ViewFiltersDto, ViewSortDto } from "@kanset/shared";
import type { FieldChip } from "./fields";

export const DEFAULT_CARD_TAG_LIMIT = 3;
export const DEFAULT_CARD_FIELD_LIMIT = 4;

export const DEFAULT_TASK_SORT: ViewSortDto = { field: "position", direction: "asc" };

export const resetTaskFilters = (): ViewFiltersDto => ({ archived: "active" });

export const isCustomSort = (sort?: ViewSortDto | readonly ViewSortDto[] | null): boolean => {
  if (!sort) return false;
  const primary: ViewSortDto | undefined = "field" in sort ? sort : sort[0];
  if (!primary) return false;
  return (
    primary.field !== DEFAULT_TASK_SORT.field || primary.direction !== DEFAULT_TASK_SORT.direction
  );
};

export const toggleFilterOption = <T extends string>(
  values: readonly T[] | undefined,
  value: T,
): T[] | undefined => {
  const current = values ?? [];
  const next = current.includes(value)
    ? current.filter((item) => item !== value)
    : [...current, value];
  return next.length > 0 ? next : undefined;
};

export const cardChipLimits = (): { readonly tags: number; readonly fields: number } => ({
  tags: DEFAULT_CARD_TAG_LIMIT,
  fields: DEFAULT_CARD_FIELD_LIMIT,
});

export const estimateFieldChipWidth = (chip: FieldChip): number => {
  const iconWidth = chip.icon ? 16 : 0;
  const labelWidth = chip.hideFieldLabel ? 0 : chip.fieldLabel.length * 6.5 + 8;
  const textWidth = chip.text.length * 6.5;
  return Math.round(16 + iconWidth + labelWidth + textWidth);
};

export interface FitChipsWidthOptions<T> {
  readonly maxWidth: number;
  readonly maxRows?: number;
  readonly maxCount?: number;
  readonly gap?: number;
  readonly overflowWidth?: number;
  readonly measureItem: (item: T) => number;
}

const fitsInChipRows = (
  widths: readonly number[],
  maxWidth: number,
  maxRows: number,
  gap: number,
): boolean => {
  let row = 1;
  let used = 0;
  for (const rawWidth of widths) {
    const width = Math.min(Math.max(0, rawWidth), maxWidth);
    if (used === 0) {
      used = width;
    } else if (used + gap + width <= maxWidth) {
      used += gap + width;
    } else {
      row += 1;
      if (row > maxRows) return false;
      used = width;
    }
  }
  return row <= maxRows;
};

export const fitChipsByWidth = <T>(
  items: readonly T[],
  options: FitChipsWidthOptions<T>,
): { readonly visible: T[]; readonly hidden: T[] } => {
  const maxWidth = Math.max(0, options.maxWidth);
  const maxRows = Math.max(1, Math.floor(options.maxRows ?? 2));
  const maxCount = Math.max(0, Math.floor(options.maxCount ?? items.length));
  const gap = Math.max(0, options.gap ?? 4);
  const overflowWidth = Math.max(0, options.overflowWidth ?? 40);

  if (items.length === 0) {
    return { visible: [], hidden: [] };
  }
  if (maxCount === 0 || maxWidth === 0) {
    return { visible: [], hidden: [...items] };
  }

  const widths = items.map(options.measureItem);
  if (items.length <= maxCount && fitsInChipRows(widths, maxWidth, maxRows, gap)) {
    return { visible: [...items], hidden: [] };
  }

  const maxVisible = Math.min(items.length - 1, maxCount);
  for (let count = maxVisible; count >= 1; count -= 1) {
    if (fitsInChipRows([...widths.slice(0, count), overflowWidth], maxWidth, maxRows, gap)) {
      return { visible: items.slice(0, count), hidden: items.slice(count) };
    }
  }
  return { visible: [], hidden: [...items] };
};
export const activeFilterKeys = (filters: ViewFiltersDto): (keyof ViewFiltersDto)[] =>
  (Object.keys(filters) as (keyof ViewFiltersDto)[]).filter((key) => {
    const value = filters[key];
    if (key === "archived") return value !== undefined && value !== "active";
    if (key === "fieldFilters") {
      return typeof value === "object" && value !== null && !Array.isArray(value)
        ? Object.keys(value).length > 0
        : false;
    }
    if (typeof value === "string") return value.trim().length > 0;
    return Array.isArray(value) ? value.length > 0 : Boolean(value);
  });

export const activeFilterCount = (filters: ViewFiltersDto): number => {
  const keys = activeFilterKeys(filters).filter((key) => key !== "fieldFilters");
  const fieldCount = Object.keys(filters.fieldFilters ?? {}).length;
  return keys.length + fieldCount;
};
