# OrbitOps — Durable Browser Execution Runtime & Call-Intent Firewall

[![CI](https://github.com/jimmyallinai/cloud-browser-agent-hub-demo/actions/workflows/ci.yml/badge.svg)](https://github.com/jimmyallinai/cloud-browser-agent-hub-demo/actions/workflows/ci.yml)

**A deterministic execution and security shell for autonomous browser/tool agents.**  
Foundation models will keep getting better at reading DOMs and planning tasks—what models cannot guarantee on their own is **crash-safe zero-replay checkpointing, indirect prompt-injection isolation, and cryptographic parameter verification before external side effects**.

---

## Architecture & Guarantees

```text
[Target Portal / Live URL]
        │
        ▼  Step 1 (READ · Playwright Headless Chromium / HTTP DOM + dom_sha256)
[Durable Step Checkpoint Engine (SQLite WAL + BEGIN IMMEDIATE)]
        │  * Mid-step crash or HTTP 504 -> resumes from exact checkpoint (0 replay)
        ▼  Step 2 (IDEMPOTENT_WRITE · DOM Indirect Prompt Injection Firewall)
[Untrusted DOM Quarantine & Structured Extractor]
        │  * Strips hidden display:none / HTML comment injections & exfil directives
        ▼  Step 3 (RECEIPT_REQUIRED · Call-Intent Gate)
[SHA-256 Call Intent (params_sha256) -> Awaiting Human Approval]
        │  * Re-hashes payload right before dispatch; blocks tampering (INTENT_HASH_MISMATCH)
        ▼  Step 4 (EXTERNAL_SINK · Webhook Dispatch / RevPilot CRM Bridge)
[Verified Receipt OR UNCERTAIN Lock on Timeout] + [SHA-256 Hash-Chained Audit Log]
```

## Quickstart (Zero Credentials Required)

Prerequisites: **Node.js >= 22.13** (`node:sqlite` built-in) and **pnpm**.

```powershell
# Windows one-click startup
.\start.ps1
```

Or run directly:
```bash
pnpm install
pnpm build
pnpm start
# Opens API + Control Room UI + Built-in Chaos Target Portals at http://127.0.0.1:3002
```

## Chaos & Replay Verification Suite

```bash
pnpm test
```

Covers:
1. **Mid-Step Crash & Zero-Replay Resume** (`tests/durable-crash-resume.test.ts`): crashes after Step 2, resumes job, asserts Steps 1 & 2 strictly have `execution_count === 1`.
2. **HTTP 504 Gateway Resilience & DOM Prompt Injection Firewall** (`tests/chaos-504-and-injection.test.ts`): recovers from real 504 target responses and quarantines hidden `display:none` + HTML comment indirect prompt injections while preserving clean extracted data.
3. **Call-Intent Cryptographic Tamper Block & `UNCERTAIN` Timeout Lock** (`tests/call-intent-firewall.test.ts`): hard-blocks modified payloads (`INTENT_HASH_MISMATCH`) and locks timed-out external writes into `UNCERTAIN` instead of blind-retrying.
