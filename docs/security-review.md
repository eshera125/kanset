# Security review — Phase 4.3c

This is a targeted static review, not a penetration test or exhaustive authorization audit.
No project code, tests, builds, or installers were run. Existing regression tests were inspected
selectively; their presence does not establish that they pass. No migrations were added.

## Findings

- **High — fixed in code, verification pending:** Unsafe cookie-authenticated REST requests had no common Origin check, including MCP token management. Login and registration were also exposed to login CSRF. D52 adds a shared guard and regression cases.
- **High — fixed in code, verification pending:** The Vite development proxy rewrote the browser Host, causing the Origin guard to reject legitimate unsafe requests. The API proxy now preserves Host; this `apps/web` change is required for the security guard to work in development.
- **Medium — fixed in code, verification pending:** OAuth token refresh could follow 307/308 redirects with the client secret and refresh token in the request body. Redirects are now rejected; regression cases cover both statuses. A compromised configured endpoint or runtime remains outside this protection.
- **Medium — open:** Login and registration have no application-level rate limiting. Deployments need rate limits at the trusted edge; a durable multi-process policy is not implemented here.
- **Medium — open:** Origin-less requests without Fetch Metadata remain accepted for existing non-browser clients. The guard relies on browser Origin/Fetch Metadata, a validated public Host, and HTTPS at the edge; it is not a CSRF-token substitute for all clients.
- **Low — partially fixed:** Responses lacked general nosniff and Referrer-Policy headers. Responses now use nosniff, with `same-origin` for HTML and `no-referrer` for API and other non-HTML responses. A CSP remains absent and needs a policy tested against the PWA, workers, maps, and deployment configuration.
- **Low — open:** Geocoder URL is administrator-configured and fetch follows redirects. Treat its endpoint and redirects as trusted infrastructure; network egress controls remain advisable.

## Scope and observations

- Auth: cookie is HttpOnly, SameSite=Lax and Secure in production; new sessions use random
  tokens stored as hashes and have a 30-day expiry. Existing nullable expiry is accepted.
  Login creates a new session. Logout revokes the presented session.
- Authorization: inspected entry points for REST authentication, E2EE personal-workspace
  checks, reseed owner checks, MCP management and selected task scope/own_only checks, and WS
  Origin handling. This does not prove every service path or live permission transition safe.
- MCP: management uses session cookies; protocol uses Bearer tokens and its own Origin policy.
  Scope, write gating, audit, and own_only have extensive existing tests, not run in this review.
- SSRF: calendar validates addresses, pins DNS resolution, and revalidates redirects; geocoder
  uses a configured endpoint. No live DNS rebinding or network tests were performed.
- Files and backup: static serving uses realpath containment; wallpaper keys are constrained;
  restore authenticates the archive before interpreting entries and validates paths. Backup CLI
  uses configured credentials and generic errors. Local filesystem races and malicious local
  administrators were not tested.
- Entitlements: inspected service checks and registration/wallpaper initialization hooks;
  exhaustive write-path and concurrent enforcement verification remains outstanding.
- Secrets and headers: session hashes and generic backup CLI errors were inspected. Logging,
  OAuth flows, CSP compatibility, and every error path were not exhaustively audited.

## Verification for curator

Run the server, web and shared typechecks, Prettier check, and the full test suite, particularly
`app.test.ts`, auth, MCP, sync, E2EE, reseed, entitlements, calendar, places, static, project,
backup and web precache tests. Exercise browser and reverse-proxy flows with the public Host preserved,
including same-host HTTPS termination, cross-origin rejection, Bearer clients, and WebSockets.
Verify a browser POST from the HTML application in production and through Vite, including that
the strict Origin guard rejects `Origin: null`.
