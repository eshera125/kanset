import type { EntitlementsUpdate } from "@kanset/shared";

export interface BillingEntitlementsSnapshot extends EntitlementsUpdate {
  externalSubscriptionId?: string | null;
}

export interface BillingProvider {
  readonly name: string;
  fetchEntitlements(
    tenantId: string,
  ): Promise<BillingEntitlementsSnapshot> | BillingEntitlementsSnapshot;
}

export class SelfHostedBillingProvider implements BillingProvider {
  readonly name = "self_hosted";

  fetchEntitlements(_tenantId: string): BillingEntitlementsSnapshot {
    return {
      planId: "self_hosted_free",
      billingCycle: "monthly",
      status: "active",
      seatLimit: null,
      storageLimitBytes: null,
      currentPeriodEnd: null,
    };
  }
}

export class StaticCloudBillingProvider implements BillingProvider {
  readonly name = "static_cloud";

  constructor(private readonly snapshot: BillingEntitlementsSnapshot) {}

  fetchEntitlements(_tenantId: string): BillingEntitlementsSnapshot {
    return { ...this.snapshot };
  }
}
