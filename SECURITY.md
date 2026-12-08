# Security Policy

## Supported Versions

| Version | Supported |
| :------ | :-------- |
| 2.8.x   | Yes       |
| < 2.8.0 | No        |

## Security Model

1. **Zero Inbound Ports**: `agenthub-runner` dials outbound TLS/WSS only.
2. **Credential Isolation**: LLM API keys never leave official local CLI runtimes.
3. **Redaction & Fencing**: Paths map to `ws-*` IDs, diffs cap at `64 KiB` (`[local_path_redacted]`), remote folder browsing is fenced by `fs_guard`, and MCP secrets scrub to key names.
4. **Generation Fencing**: Single-writer ownership enforced via `host_generation` and Ed25519 device signatures.

## Reporting a Vulnerability

Do **not** open a public issue. Report privately via [GitHub Private Vulnerability Reporting](https://github.com/xiaoran7/agenthub/security/advisories/new) with reproduction steps and affected components. Receipt is acknowledged within 48 hours.
