import { validateColumnName, type ColumnDto, type ViewFiltersDto } from "@kanset/shared";
import { SURFACE_DARK_TOKEN, SURFACE_LIGHT_TOKEN } from "./appearance";
import { describeApiError } from "./errors";

export type ColumnDirection = "left" | "right";

export interface ColumnColorPreset {
  readonly value: string;
  readonly label: string;
  readonly swatch?: string;
}

export const COLUMN_COLOR_PRESETS: readonly ColumnColorPreset[] = [
  { value: "#3e63dd", label: "Синий" },
  { value: "#30a46c", label: "Зелёный" },
  { value: "#ffb224", label: "Янтарный" },
  { value: "#f76b15", label: "Оранжевый" },
  { value: "#e5484d", label: "Красный" },
  { value: "#8b5cf6", label: "Фиолетовый" },
  { value: "#ec4899", label: "Розовый" },
  { value: "#64748b", label: "Серый" },
  { value: SURFACE_LIGHT_TOKEN, label: "Светлая", swatch: "#f8fafc" },
  { value: SURFACE_DARK_TOKEN, label: "Тёмная", swatch: "#232833" },
];

export const resolveColorPresetSwatch = (preset: ColumnColorPreset): string =>
  preset.swatch ?? preset.value;

export type ColumnNameDraftResult =
  { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: string };

export const validateColumnNameDraft = (name: string): ColumnNameDraftResult => {
  const result = validateColumnName(name);
  if (!result.ok) {
    return { ok: false, error: describeApiError(400, result.error) };
  }
  return { ok: true, value: result.value };
};

export const sortColumnsByPosition = <T extends Pick<ColumnDto, "id" | "position">>(
  columns: readonly T[],
): T[] =>
  [...columns].sort((left, right) => {
    if (left.position !== right.position) {
      return left.position - right.position;
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });

export const canMoveColumn = (
  columns: readonly Pick<ColumnDto, "id" | "position">[],
  columnId: string,
  direction: ColumnDirection,
): boolean => {
  const ordered = sortColumnsByPosition(columns);
  const index = ordered.findIndex((column) => column.id === columnId);
  if (index === -1) {
    return false;
  }
  return direction === "left" ? index > 0 : index < ordered.length - 1;
};

export const reorderColumnIds = (
  columns: readonly Pick<ColumnDto, "id" | "position">[],
  columnId: string,
  direction: ColumnDirection,
): string[] | null => {
  const ordered = sortColumnsByPosition(columns);
  const index = ordered.findIndex((column) => column.id === columnId);
  if (index === -1) {
    return null;
  }
  const targetIndex = direction === "left" ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= ordered.length) {
    return null;
  }
  const ids = ordered.map((column) => column.id);
  const currentId = ids[index];
  const targetId = ids[targetIndex];
  if (currentId === undefined || targetId === undefined) {
    return null;
  }
  ids[index] = targetId;
  ids[targetIndex] = currentId;
  return ids;
};

export const reorderColumnIdsByTarget = (
  columns: readonly Pick<ColumnDto, "id" | "position">[],
  sourceColumnId: string,
  targetColumnId: string,
): string[] | null => {
  if (sourceColumnId === targetColumnId) {
    return null;
  }
  const ordered = sortColumnsByPosition(columns);
  const sourceIndex = ordered.findIndex((column) => column.id === sourceColumnId);
  const targetIndex = ordered.findIndex((column) => column.id === targetColumnId);
  if (sourceIndex === -1 || targetIndex === -1) {
    return null;
  }
  const ids = ordered.map((column) => column.id);
  const [moved] = ids.splice(sourceIndex, 1);
  if (moved === undefined) {
    return null;
  }
  ids.splice(targetIndex, 0, moved);
  return ids;
};

export const resolveDeleteColumnOptions = (
  columns: readonly ColumnDto[],
  columnId: string,
): ColumnDto[] => sortColumnsByPosition(columns).filter((column) => column.id !== columnId);

export const canDeleteColumn = (
  columns: readonly Pick<ColumnDto, "id">[],
  columnId: string,
  visibleTaskCount: number,
): boolean => {
  const hasOtherColumn = columns.some((column) => column.id !== columnId);
  if (hasOtherColumn) {
    return true;
  }
  return visibleTaskCount === 0;
};

export const resolveColumnForTaskDraft = (
  draftColumnId: string,
  columns: readonly Pick<ColumnDto, "id">[],
  taskColumnId: string,
): string => {
  if (columns.length === 0) {
    return draftColumnId;
  }
  if (columns.some((column) => column.id === draftColumnId)) {
    return draftColumnId;
  }
  if (columns.some((column) => column.id === taskColumnId)) {
    return taskColumnId;
  }
  return columns[0]?.id ?? draftColumnId;
};

export const removeDeletedColumnFromFilters = (
  filters: ViewFiltersDto,
  deletedColumnId: string,
): ViewFiltersDto => {
  if (!filters.statusIds || !filters.statusIds.includes(deletedColumnId)) {
    return filters;
  }
  const remaining = filters.statusIds.filter((id) => id !== deletedColumnId);
  if (remaining.length > 0) {
    return { ...filters, statusIds: remaining };
  }
  const next: ViewFiltersDto = { ...filters };
  delete next.statusIds;
  return next;
};
