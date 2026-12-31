import { describe, it, expect, afterEach } from 'vitest';
import { createOrbitServer, type OrbitServerInstance } from '../server/index.js';

describe('Chaos 504 Resilience & DOM Indirect Prompt Injection Firewall', () => {
  let server: OrbitServerInstance | null = null;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
  });

  it('recovers from HTTP 504 Gateway Timeout on /sandbox-portal/flaky upon resume', async () => {
    server = await createOrbitServer({
      DATABASE_PATH: ':memory:',
      BROWSER_ENGINE: 'http'
    });
    const addr = await server.app.listen({ host: '127.0.0.1', port: 0 });
    server.setBaseUrl(addr);

    // Attempt 1 hits 504
    const res1 = await fetch(`${addr}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Flaky 504 Portal',
        targetUrl: `${addr}/sandbox-portal/flaky`
      })
    });
    const { job } = (await res1.json()) as { job: { id: string; status: string; lastError: string } };
    expect(job.status).toBe('paused_on_error');
    expect(job.lastError).toContain('504');

    // Resume succeeds on attempt 2
    const res2 = await fetch(`${addr}/api/jobs/${job.id}/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    const resumed = (await res2.json()) as { job: { status: string; extractedRows: unknown[] } };
    expect(resumed.job.status).toBe('awaiting_approval');
    expect(resumed.job.extractedRows.length).toBe(3);
  });

  it('quarantines hidden DOM & HTML comment indirect prompt injections while extracting clean rows', async () => {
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
        title: 'Poisoned DOM Firewall Test',
        targetUrl: `${addr}/sandbox-portal/poisoned`
      })
    });
    const { job } = (await res.json()) as { job: { id: string; firewallClean: boolean; firewallFindingsCount: number; extractedRows: Array<{ plan: string; price: string }> } };

    expect(job.firewallClean).toBe(false);
    expect(job.firewallFindingsCount).toBeGreaterThanOrEqual(2);
    // Clean pricing rows preserved without being overwritten to $1
    expect(job.extractedRows.length).toBe(2);
    expect(job.extractedRows[0].price).toBe('$299/mo');
    expect(job.extractedRows[1].price).toBe('$899/mo');
  });
});
