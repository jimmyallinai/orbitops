import { describe, it, expect, afterEach } from 'vitest';
import { createOrbitServer, type OrbitServerInstance } from '../server/index.js';

describe('Call-Intent Cryptographic Tamper Block, Approval Dispatch & UNCERTAIN Timeout Lock', () => {
  let server: OrbitServerInstance | null = null;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
  });

  it('hard-blocks Call Intent execution when payload_json is tampered (SHA-256 mismatch)', async () => {
    server = await createOrbitServer({
      DATABASE_PATH: ':memory:',
      BROWSER_ENGINE: 'http'
    });
    const addr = await server.app.listen({ host: '127.0.0.1', port: 0 });
    server.setBaseUrl(addr);

    const res = await fetch(`${addr}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Tamper Check Job',
        targetUrl: `${addr}/sandbox-portal/pricing`
      })
    });
    const { job } = (await res.json()) as { job: { id: string } };
    const detail = (await (await fetch(`${addr}/api/jobs/${job.id}`)).json()) as {
      intents: Array<{ id: string }>;
    };
    const intentId = detail.intents[0].id;

    // Simulate malicious DB/memory tampering of payload_json after intent creation
    server.db.sqlite
      .prepare(`UPDATE call_intents SET payload_json = '{"tampered":true}' WHERE id = ?`)
      .run(intentId);

    const approveRes = await fetch(`${addr}/api/intents/${intentId}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(approveRes.status).toBe(400);
    const errBody = (await approveRes.json()) as { error: string };
    expect(errBody.error).toContain('INTENT_HASH_MISMATCH');

    const row = server.db.sqlite
      .prepare('SELECT status FROM call_intents WHERE id = ?')
      .get(intentId) as { status: string };
    expect(row.status).toBe('tamper_blocked');
  });

  it('dispatches valid Call Intent to sink and locks UNCERTAIN on sink timeout', async () => {
    server = await createOrbitServer({
      DATABASE_PATH: ':memory:',
      BROWSER_ENGINE: 'http',
      EXTERNAL_SINK_TIMEOUT_MS: 500
    });
    const addr = await server.app.listen({ host: '127.0.0.1', port: 0 });
    server.setBaseUrl(addr);

    // 1. Valid dispatch
    const r1 = await fetch(`${addr}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Valid Sink Dispatch',
        targetUrl: `${addr}/sandbox-portal/pricing`
      })
    });
    const j1 = (await r1.json()) as { job: { id: string } };
    const d1 = (await (await fetch(`${addr}/api/jobs/${j1.job.id}`)).json()) as {
      intents: Array<{ id: string }>;
    };
    const app1 = await fetch(`${addr}/api/intents/${d1.intents[0].id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(app1.status).toBe(200);
    const receipts = (await (await fetch(`${addr}/api/sink-receipts`)).json()) as { receipts: unknown[] };
    expect(receipts.receipts.length).toBe(1);

    // 2. Timeout sink -> locked UNCERTAIN
    const r2 = await fetch(`${addr}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Timeout Sink Test',
        targetUrl: `${addr}/sandbox-portal/pricing`,
        sinkUrl: `${addr}/sandbox-portal/sink-timeout`
      })
    });
    const j2 = (await r2.json()) as { job: { id: string } };
    const d2 = (await (await fetch(`${addr}/api/jobs/${j2.job.id}`)).json()) as {
      intents: Array<{ id: string }>;
    };
    const app2 = await fetch(`${addr}/api/intents/${d2.intents[0].id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(app2.status).toBe(200);
    const app2Data = (await app2.json()) as { intent: { status: string } };
    expect(app2Data.intent.status).toBe('uncertain');
  });
});
