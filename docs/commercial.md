# Commercial Model

KanSet is open source under **AGPL-3.0-only**. Commercial sustainability follows the
Vikunja model: free self-hosting for everyone, plus a paid managed Cloud, with no
separate paid feature tier.

## Free self-hosted edition

- Free for any number of users, including companies.
- All product features are included; there is no Pro/Enterprise feature gate.
- You run it on your own infrastructure and manage backups/updates yourself.
- Source code is public under AGPL-3.0; network users must be able to obtain the
  modified source as required by the license.

## Paid Cloud (planned)

- Managed **single-tenant** instances: one instance per customer/team, hosted and
  operated by us.
- Monthly billing with team plans (number of seats and storage limits), defined later.
- Billing/entitlements are abstracted so team plans and monthly subscriptions can be
  added without changing the core architecture.
- Personal workspaces remain E2EE on Cloud: the operator cannot read their content.
- Multi-tenant SaaS is not part of v1.

## What is not planned

- No separate Pro add-on or license-key gated feature set.
- No feature paywalls in the free self-hosted edition.
- No ads or data resale.

## License FAQ

- **Can I self-host in my company?** Yes, free, any number of users.
- **Can I modify KanSet?** Yes, under AGPL-3.0; modified network deployments must offer
  their source as required by the license.
- **Can I offer a competing hosted service?** You may, but AGPL-3.0 obligations apply to
  your modifications.
- **What happens if Cloud subscription ends?** Your data remains exportable; a
  self-hosted instance can be run with the same open-source code.

Cloud entitlements are supplied through an abstract provider. The static provider reads
optional `KANSET_CLOUD_*` settings; the server stores no payment credentials. Seat and
wallpaper storage limits apply only to Cloud. Canceled or suspended subscriptions block
new seats and wallpaper uploads; reads and personal E2EE remain available for export.
