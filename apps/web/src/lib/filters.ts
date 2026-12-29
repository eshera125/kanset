import type { ViewFiltersDto } from "@kanset/shared";

export const cardChipLimits = (hasDueDate: boolean, hasAssignees: boolean, tagCount: number) => {
  const remaining = 4 - Number(hasDueDate) - Number(hasAssignees);
  return { tags: remaining, fields: Math.max(0, remaining - tagCount) };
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
