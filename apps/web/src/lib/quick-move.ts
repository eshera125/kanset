export interface QuickMoveTarget<T extends { readonly key: string }> {
  readonly key: string;
  readonly label: string;
  readonly group: T;
}

export interface BuildQuickMoveTargetsInput<T extends { readonly key: string }> {
  readonly groups: readonly T[];
  readonly sourceKey: string;
  readonly labelFor: (group: T) => string;
  readonly canMove: (group: T) => boolean;
}

export const buildQuickMoveTargets = <T extends { readonly key: string }>(
  input: BuildQuickMoveTargetsInput<T>,
): QuickMoveTarget<T>[] => {
  const seen = new Set<string>();
  const targets: QuickMoveTarget<T>[] = [];
  for (const group of input.groups) {
    if (group.key === input.sourceKey || seen.has(group.key)) {
      continue;
    }
    seen.add(group.key);
    if (!input.canMove(group)) {
      continue;
    }
    targets.push({ key: group.key, label: input.labelFor(group), group });
  }
  return targets;
};

export type QuickMoveKeyAction = "next" | "previous" | "first" | "last" | "select" | "close";

export interface QuickMoveKeyResult {
  readonly action: QuickMoveKeyAction;
  readonly index: number;
}

export const resolveQuickMoveKey = (key: string): QuickMoveKeyAction | null => {
  switch (key) {
    case "ArrowDown":
      return "next";
    case "ArrowUp":
      return "previous";
    case "Home":
      return "first";
    case "End":
      return "last";
    case "Enter":
    case " ":
      return "select";
    case "Escape":
      return "close";
    default:
      return null;
  }
};

export const clampQuickMoveIndex = (index: number, count: number): number => {
  if (count <= 0) {
    return -1;
  }
  if (!Number.isFinite(index) || index < 0) {
    return 0;
  }
  const normalized = Math.trunc(index);
  return normalized >= count ? count - 1 : normalized;
};

export const stepQuickMoveIndex = (index: number, delta: number, count: number): number => {
  if (count <= 0) {
    return -1;
  }
  const current = clampQuickMoveIndex(index, count);
  const remainder = (current + delta) % count;
  return remainder < 0 ? remainder + count : remainder;
};

export const applyQuickMoveKey = (
  key: string,
  index: number,
  count: number,
): QuickMoveKeyResult | null => {
  const action = resolveQuickMoveKey(key);
  if (!action) {
    return null;
  }
  if (action === "close") {
    return { action, index: clampQuickMoveIndex(index, count) };
  }
  if (count <= 0) {
    return null;
  }
  switch (action) {
    case "next":
      return { action, index: stepQuickMoveIndex(index, 1, count) };
    case "previous":
      return { action, index: stepQuickMoveIndex(index, -1, count) };
    case "first":
      return { action, index: 0 };
    case "last":
      return { action, index: count - 1 };
    case "select":
      return { action, index: clampQuickMoveIndex(index, count) };
    default:
      return null;
  }
};
