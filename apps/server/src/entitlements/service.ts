import type { DatabaseSync } from "node:sqlite";
import {
  validateEntitlementsUpdate,
  type DeploymentEdition,
  type EntitlementsDto,
  type EntitlementsResponse,
  type EntitlementsUpdate,
  type SubscriptionStatus,
} from "@kanset/shared";
import { HttpError } from "../errors";
import { SelfHostedBillingProvider, type BillingProvider } from "./provider";

interface EntitlementsRow {
  plan_id: string;
  billing_cycle: "monthly";
  status: SubscriptionStatus;
  seat_limit: number | null;
  storage_limit_bytes: number | null;
  current_period_end: string | null;
  updated_at: string;
}

export class EntitlementsService {
  private readonly now: () => Date;
  private readonly initializedAt: string;

  constructor(
    private readonly db: DatabaseSync,
    private readonly edition: DeploymentEdition,
    private readonly tenantId: string | null,
    now?: () => Date,
  ) {
    this.now = now ?? (() => new Date());
    this.initializedAt = this.now().toISOString();
  }

  matchesContext(
    db: DatabaseSync | undefined,
    edition: DeploymentEdition,
    tenantId: string | null,
  ): boolean {
    return this.db === db && this.edition === edition && this.tenantId === tenantId;
  }

  async syncFromProvider(provider: BillingProvider): Promise<void> {
    const snapshot = await provider.fetchEntitlements(this.tenantId ?? "");
    const update: EntitlementsUpdate = {
      planId: snapshot.planId,
      billingCycle: snapshot.billingCycle,
      status: snapshot.status,
      seatLimit: snapshot.seatLimit,
      storageLimitBytes: snapshot.storageLimitBytes,
      currentPeriodEnd: snapshot.currentPeriodEnd,
    };
    if (!validateEntitlementsUpdate(update).ok || !provider.name.trim()) {
      throw new Error("Invalid billing provider snapshot");
    }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          "INSERT INTO instance_entitlements (id, plan_id, billing_cycle, status, seat_limit, " +
            "storage_limit_bytes, current_period_end, provider, external_subscription_id, updated_at) " +
            "VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET " +
            "plan_id = excluded.plan_id, billing_cycle = excluded.billing_cycle, " +
            "status = excluded.status, seat_limit = excluded.seat_limit, " +
            "storage_limit_bytes = excluded.storage_limit_bytes, " +
            "current_period_end = excluded.current_period_end, provider = excluded.provider, " +
            "external_subscription_id = excluded.external_subscription_id, updated_at = excluded.updated_at",
        )
        .run(
          update.planId,
          update.billingCycle,
          update.status,
          update.seatLimit,
          update.storageLimitBytes,
          update.currentPeriodEnd,
          provider.name,
          snapshot.externalSubscriptionId ?? null,
          this.now().toISOString(),
        );
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getEntitlements(): EntitlementsDto {
    const raw: unknown = this.db.prepare("SELECT * FROM instance_entitlements WHERE id = 1").get();
    const row = raw as EntitlementsRow | undefined;
    if (this.edition === "self_hosted") {
      return {
        ...new SelfHostedBillingProvider().fetchEntitlements(""),
        edition: this.edition,
        tenantId: this.tenantId,
        updatedAt: row?.updated_at ?? this.initializedAt,
      };
    }
    if (!row) throw new Error("Cloud entitlements have not been initialized");
    return {
      edition: this.edition,
      tenantId: this.tenantId,
      planId: row.plan_id,
      billingCycle: row.billing_cycle,
      status: row.status,
      seatLimit: row.seat_limit,
      storageLimitBytes: row.storage_limit_bytes,
      currentPeriodEnd: row.current_period_end,
      updatedAt: row.updated_at,
    };
  }

  getSummary(): EntitlementsResponse {
    const seats = this.db
      .prepare("SELECT COUNT(*) AS count FROM users WHERE state = 'active'")
      .get();
    const storage = this.db
      .prepare(
        "SELECT (" +
          "(SELECT COALESCE(SUM(size_bytes), 0) FROM project_wallpapers) + " +
          "(SELECT COALESCE(SUM(size_bytes), 0) FROM workspace_wallpapers) + " +
          "(SELECT COALESCE(SUM(size_bytes), 0) FROM user_wallpapers) + " +
          "(SELECT COALESCE(SUM(tc.size_bytes), 0) FROM task_cover_assets tc " +
          "WHERE tc.task_id IN (SELECT MIN(tc2.task_id) FROM task_cover_assets tc2 GROUP BY tc2.storage_key))" +
          ") AS count",
      )
      .get();
    return {
      entitlements: this.getEntitlements(),
      usage: { activeSeats: Number(seats?.count ?? 0), storageBytes: Number(storage?.count ?? 0) },
    };
  }

  assertCanAddSeat(additionalSeats = 1): void {
    if (this.edition === "self_hosted") return;
    const { entitlements, usage } = this.getSummary();
    this.assertActive(entitlements);
    if (
      entitlements.seatLimit !== null &&
      usage.activeSeats + additionalSeats > entitlements.seatLimit
    ) {
      throw new HttpError("seat_limit_reached", 403);
    }
  }

  assertCanUseStorage(deltaBytes: number): void {
    if (this.edition === "self_hosted") return;
    const { entitlements, usage } = this.getSummary();
    this.assertActive(entitlements);
    if (
      entitlements.storageLimitBytes !== null &&
      deltaBytes > 0 &&
      usage.storageBytes + deltaBytes > entitlements.storageLimitBytes
    ) {
      throw new HttpError("storage_limit_reached", 413);
    }
  }

  private assertActive(entitlements: EntitlementsDto): void {
    if (entitlements.status === "canceled" || entitlements.status === "suspended") {
      throw new HttpError("subscription_inactive", 402);
    }
  }
}
