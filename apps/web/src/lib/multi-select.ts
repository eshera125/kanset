export interface MultiSelectOption {
  readonly id: string;
  readonly label: string;
  readonly color?: string | null;
  readonly meta?: string | null;
}

export const normalizeMultiSelectQuery = (query: string): string =>
  query.trim().toLocaleLowerCase("ru-RU");

export const filterMultiSelectOptions = (
  options: readonly MultiSelectOption[],
  query: string,
): MultiSelectOption[] => {
  const normalized = normalizeMultiSelectQuery(query);
  if (!normalized) {
    return [...options];
  }
  return options.filter((option) => {
    const label = option.label.toLocaleLowerCase("ru-RU");
    if (label.includes(normalized)) {
      return true;
    }
    const meta = option.meta?.toLocaleLowerCase("ru-RU") ?? "";
    return meta.includes(normalized);
  });
};

export const toggleMultiSelectId = (selected: readonly string[], id: string): string[] => {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const item of selected) {
    if (!seen.has(item)) {
      seen.add(item);
      unique.push(item);
    }
  }
  if (seen.has(id)) {
    return unique.filter((item) => item !== id);
  }
  return [...unique, id];
};

export const removeMultiSelectId = (selected: readonly string[], id: string): string[] => {
  const seen = new Set<string>();
  const next: string[] = [];
  for (const item of selected) {
    if (item === id || seen.has(item)) {
      continue;
    }
    seen.add(item);
    next.push(item);
  }
  return next;
};

export const resolveSelectedOptions = (
  options: readonly MultiSelectOption[],
  selected: readonly string[],
  fallbackLabel: (id: string) => string = (id) => id,
): MultiSelectOption[] => {
  const byId = new Map(options.map((option) => [option.id, option]));
  const seen = new Set<string>();
  const resolved: MultiSelectOption[] = [];
  for (const id of selected) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const existing = byId.get(id);
    resolved.push(existing ?? { id, label: fallbackLabel(id) });
  }
  return resolved;
};

export const mergeSelectedFallbackOptions = (
  options: readonly MultiSelectOption[],
  selected: readonly string[],
  fallbackLabel: (id: string) => string = (id) => id,
): MultiSelectOption[] => {
  const known = new Set(options.map((option) => option.id));
  const merged: MultiSelectOption[] = [...options];
  const seenMissing = new Set<string>();
  for (const id of selected) {
    if (known.has(id) || seenMissing.has(id)) {
      continue;
    }
    seenMissing.add(id);
    merged.push({ id, label: fallbackLabel(id) });
  }
  return merged;
};
