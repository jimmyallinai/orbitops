import { describe, it, expect, afterEach } from 'vitest';
import { createOrbitServer, type OrbitServerInstance } from '../server/index.js';

describe('Durable Step-Level Checkpoint: Mid-Job Crash & Zero-Replay Resume', () => {
  let server: OrbitServerInstance | null = null;

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
  });

  it('resumes cleanly after crash following Step 2 with execution_count === 1 on Steps 1 & 2 (ZERO replay)', async () => {
    server = await createOrbitServer({
      DATABASE_PATH: ':memory:',
      BROWSER_ENGINE: 'http',
      EXTERNAL_SINK_ENABLED: false
    });
    const addr = await server.app.listen({ host: '127.0.0.1', port: 0 });
    server.setBaseUrl(addr);

    // 1. Create job that crashes right after Step 2 checkpoint
    const createRes = await fetch(`${addr}/api/jobs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Crash Resume Test',
        targetUrl: `${addr}/sandbox-portal/pricing`,
        simulateCrashAfterStep: 2
      })
    });
    expect(createRes.status).toBe(201);
    const { job } = (await createRes.json()) as { job: { id: string; status: string } };
    expect(job.status).toBe('paused_on_error');

    // 2. Resume job from exact persisted checkpoint
    const resumeRes = await fetch(`${addr}/api/jobs/${job.id}/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}'
    });
    expect(resumeRes.status).toBe(200);
    const resumed = (await resumeRes.json()) as { job: { status: string } };
    expect(resumed.job.status).toBe('awaiting_approval');

    // 3. Verify Steps 1 & 2 were NEVER replayed (executionCount === 1)
    const detailRes = await fetch(`${addr}/api/jobs/${job.id}`);
    const detail = (await detailRes.json()) as {
      steps: Array<{ stepNumber: number; status: string; executionCount: number }>;
      intents: Array<{ id: string; status: string }>;
    };

    const s1 = detail.steps.find((s) => s.stepNumber === 1)!;
    const s2 = detail.steps.find((s) => s.stepNumber === 2)!;
    const s3 = detail.steps.find((s) => s.stepNumber === 3)!;
    const s4 = detail.steps.find((s) => s.stepNumber === 4)!;

    expect(s1.status).toBe('completed');
    expect(s1.executionCount).toBe(1);
    expect(s2.status).toBe('completed');
    expect(s2.executionCount).toBe(1);
    expect(s3.status).toBe('completed');
    expect(s3.executionCount).toBe(1);
    expect(s4.status).toBe('awaiting_approval');
    expect(detail.intents.length).toBe(1);
  });
});
