# Contributing to KanSet

Thanks for considering a contribution.

## Ground rules

- KanSet is licensed under AGPL-3.0-only. By contributing, you agree your contribution is
  licensed under the same license.
- Keep changes focused on the agreed scope in [docs/spec.md](docs/spec.md). For larger
  features or behavior changes, open an issue/discussion first so the approach can be
  agreed.
- Never commit secrets, tokens, personal data or backup passphrases.

## Development workflow

1. Fork the repository and create a branch.
2. Run `npm install`, implement, and verify with:
   ```bash
   npm run format:check
   npm run typecheck
   npm run build
   ```
3. Add tests for new behavior (test infrastructure is being added in phase 1).
4. Open a pull request describing what changed and how it was verified.

## Commit style

Use concise conventional-style messages (e.g. `feat: add project roles`, `fix: handle
offline reconnect`).

## Reporting security issues

Do not open public issues for vulnerabilities. See [SECURITY.md](SECURITY.md).

## Code of conduct

Be respectful, constructive and patient. Harassment or discriminatory behavior is not
tolerated.
