# Security Policy

## Reporting a vulnerability

Do not disclose security issues publicly. Use GitHub's private vulnerability reporting
("Security" tab → "Report a vulnerability") on this repository, or contact the maintainer
directly if that is unavailable.

Please include:

- affected component/version or commit;
- reproduction steps or proof of concept;
- impact assessment (confidentiality, integrity, availability);
- suggested mitigation if known.

## Scope

KanSet handles team task data, authentication, sync and personal end-to-end encrypted
workspaces. High-impact areas include:

- authentication/session handling and invite links;
- per-document authorization in the sync gateway;
- E2EE key handling and metadata leakage;
- backup encryption and Google Drive OAuth handling;
- MCP token scopes and write opt-in gates.

## Design notes

- Personal workspace content is E2EE; no server-side admin backdoor is intended.
- Team workspace content is intentionally readable on the server for search, automation,
  calendar and MCP features.
- The web client is served by the server; a compromised server can serve modified client
  code. See [docs/permissions-and-privacy.md](docs/permissions-and-privacy.md) for the
  threat model.
- Never store secrets, tokens or backup passphrases in the repository.
