# Development Guide

## Requirements

- Node.js 22+
- npm 10+
- Git

## Setup

```bash
npm install
```

Run both processes:

```bash
npm run dev
```

Or separately:

```bash
npm run dev:server   # http://localhost:3000, GET /api/health
npm run dev:web      # http://localhost:5173 (proxies /api to :3000)
```

## Checks

```bash
npm run typecheck
npm run build
npm run format:check
```

The CI workflow template lives at `.github/ci-workflow.yml.example`. Copy it to
`.github/workflows/ci.yml` once a GitHub token with `workflow` scope is available; it
runs the same checks on every push and pull request.

## Repository layout

```text
apps/server/        Node/TS API, sync gateway, MCP, jobs
apps/web/           React + Vite PWA
packages/shared/    shared constants and domain types
docs/               product and architecture documentation
```

## Conventions

- TypeScript strict mode; ESM (`"type": "module"`).
- Prettier formatting is enforced.
- Domain language in code and docs is English.
- No secrets or personal data in commits.
- New behavior belongs to the agreed scope in [spec.md](spec.md); major decisions are
  recorded in [decisions.md](decisions.md).
- License header is not required per file; the repository is AGPL-3.0-only.

## Planned tooling

- Unit/integration tests: Vitest.
- End-to-end tests: Playwright.
- Local sync tests: multi-client Yjs convergence and offline replay.
- Docs and configuration in `.env.example` as features land.

## Environment variables (initial)

```bash
PORT=3000
```

Future variables (database path, public URL, SMTP, Google OAuth, maps, backups) will be
documented in [deployment.md](deployment.md) as they are implemented.
