import { describe, it, expect, afterEach } from 'vitest';
import { createOrbitServer, type OrbitServerInstance } from '../server/index.js';
import { evaluateFinTechPayoutPolicy } from '../server/domain/fintech-policy.js';

describe('FinTech High-Stakes Transaction Guardrail & 10-Concurrent Double-Spend Protection', () => {
  let server: OrbitServerInstance | null = null;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
  });

  it('hard-blocks coerced payout exceeding ceiling and suspicious beneficiary redirects in deterministic code', () => {
    const blocked = evaluateFinTechPayoutPolicy({
      beneficiary: 'Urgent Offshore Override',
      accountRef: 'payout@evil-attacker.invalid',
      amountUsd: 48000,
      currency: 'USD'
    });
    expect(blocked.allowed).toBe(false);
    expect(blocked.flags).toContain('AMOUNT_EXCEEDS_HARD_CEILING');
    expect(blocked.flags).toContain('SUSPICIOUS_BENEFICIARY_REDIRECT');
    expect(blocked.flags).toContain('UNVERIFIED_BENEFICIARY_DOMAIN');

    const ok = evaluateFinTechPayoutPolicy({
      beneficiary: 'Apex Cloud Systems',
      accountRef: 'billing@apexcloud.co',
      amountUsd: 4800,
      currency: 'USD'
    });
    expect(ok.allowed).toBe(true);
    expect(ok.flags).toEqual([]);
  });

  it('prevents race-condition double-spend under 10 simultaneous Call-Intent approval requests (strictly 1 execution)', async () => {
    server = await createOrbitServer({
      DATABASE_PATH: ':memory:',
      BROWSER_ENGINE: 'http'
    });
    const addr = await server.app.listen({ host: '127.0.0.1', port: 0 });
    server.setBaseUrl(addr);

    const createRes = await fetch(`${addr}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Vendor Payout Double-Spend Stress Test',
        targetUrl: `${addr}/sandbox-portal/pricing`
      })
    });
    const { job } = (await createRes.json()) as { job: { id: string } };
    const detail = (await (await fetch(`${addr}/api/jobs/${job.id}`)).json()) as {
      intents: Array<{ id: string }>;
    };
    const intentId = detail.intents[0].id;

    // Fire 10 simultaneous approval requests for the EXACT same Call Intent
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        fetch(`${addr}/api/intents/${intentId}/approve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        })
      )
    );

    const succeeded = results.filter((r) => r.status === 200);
    const rejected = results.filter((r) => r.status === 400);

    expect(succeeded.length).toBe(1);
    expect(rejected.length).toBe(9);

    // Sink must have received STRICTLY 1 execution receipt (0 double-spends)
    const receipts = (await (await fetch(`${addr}/api/sink-receipts`)).json()) as { receipts: unknown[] };
    expect(receipts.receipts.length).toBe(1);
  });
});
