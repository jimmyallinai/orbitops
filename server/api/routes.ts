import type { FastifyInstance } from 'fastify';
import { CreateJobInputSchema } from '../../shared/types.js';
import type { OrbitDatabase } from '../db/database.js';
import type { OrbitConfig } from '../config.js';
import { DurableRuntime, mapIntentRow, mapJobRow, mapStepRow } from '../domain/runtime.js';
import { appendAudit, verifyAuditChain } from '../domain/audit.js';

export function registerApiRoutes(
  app: FastifyInstance,
  deps: { db: OrbitDatabase; config: OrbitConfig; runtime: DurableRuntime }
): void {
  const { db, config, runtime } = deps;

  app.get('/api/health', async () => {
    const chain = verifyAuditChain(db);
    return {
      ok: true,
      browserEngine: config.BROWSER_ENGINE,
      externalSinkEnabled: config.EXTERNAL_SINK_ENABLED,
      auditChainValid: chain.valid,
      auditEntries: chain.total
    };
  });

  app.get('/api/jobs', async () => {
    const rows = db.sqlite.prepare('SELECT * FROM jobs ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
    return { jobs: rows.map(mapJobRow) };
  });

  app.post('/api/jobs', async (req, reply) => {
    try {
      const parsed = CreateJobInputSchema.parse(req.body);
      const job = runtime.createJob(parsed);
      const afterRun = await runtime.runOrResumeJob(job.id, {
        simulateCrashAfterStep: parsed.simulateCrashAfterStep
      });
      return reply.code(201).send({ job: afterRun });
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Invalid job payload' });
    }
  });

  app.get<{ Params: { id: string } }>('/api/jobs/:id', async (req, reply) => {
    const row = db.sqlite.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return reply.code(404).send({ error: 'Job not found' });

    const steps = (
      db.sqlite
        .prepare('SELECT * FROM job_steps WHERE job_id = ? ORDER BY step_number ASC')
        .all(req.params.id) as Array<Record<string, unknown>>
    ).map(mapStepRow);

    const intents = (
      db.sqlite
        .prepare('SELECT * FROM call_intents WHERE job_id = ? ORDER BY created_at DESC')
        .all(req.params.id) as Array<Record<string, unknown>>
    ).map(mapIntentRow);

    return {
      job: mapJobRow(row),
      firewallFindings: JSON.parse(String(row.firewall_findings_json || '[]')),
      steps,
      intents
    };
  });

  app.post<{ Params: { id: string } }>('/api/jobs/:id/resume', async (req, reply) => {
    try {
      const job = await runtime.runOrResumeJob(req.params.id);
      return { job };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Resume failed' });
    }
  });

  app.get('/api/intents', async () => {
    const rows = db.sqlite
      .prepare('SELECT * FROM call_intents ORDER BY created_at DESC')
      .all() as Array<Record<string, unknown>>;
    return { intents: rows.map(mapIntentRow) };
  });

  app.post<{ Params: { id: string } }>('/api/intents/:id/approve', async (req, reply) => {
    try {
      const intent = await runtime.approveAndExecuteIntent(req.params.id, 'operator');
      return { intent };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Approval failed' });
    }
  });

  app.post<{ Params: { id: string } }>('/api/intents/:id/reject', async (req, reply) => {
    const now = new Date().toISOString();
    const row = db.sqlite.prepare('SELECT * FROM call_intents WHERE id = ?').get(req.params.id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return reply.code(404).send({ error: 'Intent not found' });

    db.withImmediateTx(() => {
      db.sqlite
        .prepare(`UPDATE call_intents SET status = 'rejected', updated_at = ? WHERE id = ?`)
        .run(now, req.params.id);
      db.sqlite
        .prepare(`UPDATE jobs SET status = 'failed', last_error = 'Call Intent rejected by human operator', updated_at = ? WHERE id = ?`)
        .run(now, String(row.job_id));
      appendAudit(db, {
        actor: 'operator',
        action: 'intent.rejected',
        entityType: 'call_intent',
        entityId: req.params.id,
        payload: { jobId: row.job_id }
      });
    });

    const updated = db.sqlite.prepare('SELECT * FROM call_intents WHERE id = ?').get(req.params.id) as Record<
      string,
      unknown
    >;
    return { intent: mapIntentRow(updated) };
  });

  app.get('/api/sink-receipts', async () => {
    const rows = db.sqlite
      .prepare('SELECT * FROM sink_receipts ORDER BY created_at DESC LIMIT 50')
      .all() as Array<Record<string, unknown>>;
    return {
      receipts: rows.map((r) => ({
        id: String(r.id),
        intentId: r.intent_id ? String(r.intent_id) : null,
        paramsSha256: r.params_sha256 ? String(r.params_sha256) : null,
        payloadJson: String(r.payload_json),
        createdAt: String(r.created_at)
      }))
    };
  });

  app.get('/api/audit', async () => {
    const rows = db.sqlite
      .prepare('SELECT * FROM audit_logs ORDER BY seq DESC LIMIT 200')
      .all() as Array<Record<string, unknown>>;
    const chain = verifyAuditChain(db);
    return {
      chainValid: chain.valid,
      totalEntries: chain.total,
      logs: rows.map((r) => ({
        seq: Number(r.seq),
        id: String(r.id),
        actor: String(r.actor),
        action: String(r.action),
        entityType: String(r.entity_type),
        entityId: String(r.entity_id),
        payload: JSON.parse(String(r.payload_json || '{}')),
        prevHash: String(r.prev_hash),
        entryHash: String(r.entry_hash),
        createdAt: String(r.created_at)
      }))
    };
  });
}
