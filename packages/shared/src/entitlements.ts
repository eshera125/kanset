import type { ValidationResult } from "./auth";

export type DeploymentEdition = "self_hosted" | "cloud";
export type BillingCycle = "monthly";
export type SubscriptionStatus = "active" | "trialing" | "past_due" | "canceled" | "suspended";

export interface EntitlementsDto {
  edition: DeploymentEdition;
  tenantId: string | null;
  planId: string;
  billingCycle: BillingCycle;
  status: SubscriptionStatus;
  seatLimit: number | null;
  storageLimitBytes: number | null;
  currentPeriodEnd: string | null;
  updatedAt: string;
}

export interface UsageSummaryDto {
  activeSeats: number;
  storageBytes: number;
}

export interface EntitlementsResponse {
  entitlements: EntitlementsDto;
  usage: UsageSummaryDto;
}

export type EntitlementsUpdate = Omit<EntitlementsDto, "edition" | "tenantId" | "updatedAt">;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const hasKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

const isTimestamp = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(
      value,
    );
  if (!match || Number.isNaN(Date.parse(value))) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    Number(match[4]) < 24 &&
    Number(match[5]) < 60 &&
    Number(match[6]) < 60 &&
    (match[7] === undefined || (Number(match[7]) < 24 && Number(match[8]) < 60))
  );
};

const isCount = (value: unknown, min: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min;

const updateKeys = [
  "planId",
  "billingCycle",
  "status",
  "seatLimit",
  "storageLimitBytes",
  "currentPeriodEnd",
] as const;

const validUpdate = (value: Record<string, unknown>): boolean =>
  typeof value.planId === "string" &&
  value.planId.trim().length > 0 &&
  value.billingCycle === "monthly" &&
  (value.status === "active" ||
    value.status === "trialing" ||
    value.status === "past_due" ||
    value.status === "canceled" ||
    value.status === "suspended") &&
  (value.seatLimit === null || isCount(value.seatLimit, 1)) &&
  (value.storageLimitBytes === null || isCount(value.storageLimitBytes, 0)) &&
  (value.currentPeriodEnd === null || isTimestamp(value.currentPeriodEnd));

export function validateEntitlementsUpdate(value: unknown): ValidationResult<EntitlementsUpdate> {
  if (!isRecord(value) || !hasKeys(value, updateKeys) || !validUpdate(value)) {
    return { ok: false, error: "invalid_entitlements" };
  }
  return { ok: true, value: value as unknown as EntitlementsUpdate };
}

export function validateEntitlementsResponse(
  value: unknown,
): ValidationResult<EntitlementsResponse> {
  if (!isRecord(value) || !hasKeys(value, ["entitlements", "usage"])) {
    return { ok: false, error: "invalid_entitlements_response" };
  }
  const { entitlements, usage } = value;
  if (
    !isRecord(entitlements) ||
    !hasKeys(entitlements, [...updateKeys, "edition", "tenantId", "updatedAt"]) ||
    !validUpdate(entitlements) ||
    (entitlements.edition !== "self_hosted" && entitlements.edition !== "cloud") ||
    (entitlements.tenantId === null
      ? entitlements.edition === "cloud"
      : typeof entitlements.tenantId !== "string" ||
        !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(entitlements.tenantId)) ||
    !isTimestamp(entitlements.updatedAt) ||
    !isRecord(usage) ||
    !hasKeys(usage, ["activeSeats", "storageBytes"]) ||
    !isCount(usage.activeSeats, 0) ||
    !isCount(usage.storageBytes, 0)
  ) {
    return { ok: false, error: "invalid_entitlements_response" };
  }
  return { ok: true, value: value as unknown as EntitlementsResponse };
}
