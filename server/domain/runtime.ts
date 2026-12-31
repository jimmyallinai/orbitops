import crypto from 'node:crypto';
import type { OrbitDatabase } from '../db/database.js';
import type { OrbitConfig } from '../config.js';
import type {
  CallIntentRecord,
  CreateJobInput,
  JobRecord,
  JobStepRecord
} from '../../shared/types.js';
import { fetchTargetPage } from '../browser/fetcher.js';
import { runDomFirewallAndExtract } from './firewall.js';
import { appendAudit } from './audit.js';

export function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function mapJobRow(row: Record<string, unknown>): JobRecord {
  return {
    id: String(row.id),
    title: String(row.title),
    targetUrl: String(row.target_url),
    sinkUrl: String(row.sink_url ?? ''),
    status: row.status as JobRecord['status'],
    currentStep: Number(row.current_step),
    domSha256: row.dom_sha256 ? String(row.dom_sha256) : null,
    browserEngineUsed: row.browser_engine_used ? String(row.browser_engine_used) : null,
    firewallClean:
      row.firewall_clean === null || row.firewall_clean === undefined ? null : Number(row.firewall_clean) === 1,
    firewallFindingsCount: JSON.parse(String(row.firewall_findings_json || '[]')).length,
    extractedRows: JSON.parse(String(row.extracted_rows_json || '[]')),
    lastError: row.last_error ? String(row.last_error) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export function mapStepRow(row: Record<string, unknown>): JobStepRecord {
  return {
    id: String(row.id),
    jobId: String(row.job_id),
    stepNumber: Number(row.step_number),
    name: String(row.name),
    sideEffectClass: row.side_effect_class as JobStepRecord['sideEffectClass'],
    status: row.status as JobStepRecord['status'],
    executionCount: Number(row.execution_count),
    checkpointJson: row.checkpoint_json ? JSON.parse(String(row.checkpoint_json)) : null,
    lastError: row.last_error ? String(row.last_error) : null,
    startedAt: row.started_at ? String(row.started_at) : null,
    completedAt: row.completed_at ? String(row.completed_at) : null,
    updatedAt: String(row.updated_at)
  };
}

export function mapIntentRow(row: Record<string, unknown>): CallIntentRecord {
  return {
    id: String(row.id),
    jobId: String(row.job_id),
    stepId: String(row.step_id),
    actionName: String(row.action_name),
    targetUrl: String(row.target_url),
    payloadJson: String(row.payload_json),
    paramsSha256: String(row.params_sha256),
    status: row.status as CallIntentRecord['status'],
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    approvedAt: row.approved_at ? String(row.approved_at) : null,
    receiptJson: row.receipt_json ? JSON.parse(String(row.receipt_json)) : null,
    lastError: row.last_error ? String(row.last_error) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

const STEP_DEFS = [
  { stepNumber: 1, name: 'fetch_dom', sideEffectClass: 'read' as const },
  { stepNumber: 2, name: 'extract_and_firewall', sideEffectClass: 'idempotent_write' as const },
  { stepNumber: 3, name: 'create_call_intent', sideEffectClass: 'receipt_required' as const },
  { stepNumber: 4, name: 'dispatch_external_sink', sideEffectClass: 'external_sink' as const }
];

export class DurableRuntime {
  constructor(
    private readonly db: OrbitDatabase,
    private readonly config: OrbitConfig,
    private readonly getBaseUrl: () => string
  ) {}

  public createJob(input: CreateJobInput): JobRecord {
    const now = new Date().toISOString();
    const jobId = `job_${crypto.randomUUID().slice(0, 12)}`;
    const defaultSink = this.config.DEFAULT_SINK_URL || `${this.getBaseUrl()}/sandbox-portal/sink`;
    const sinkUrl = input.sinkUrl?.trim() || defaultSink;

    return this.db.withImmediateTx(() => {
      this.db.sqlite
        .prepare(
          `INSERT INTO jobs (id, title, target_url, sink_url, status, current_step, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'queued', 1, ?, ?)`
        )
        .run(jobId, input.title, input.targetUrl, sinkUrl, now, now);

      for (const s of STEP_DEFS) {
        this.db.sqlite
          .prepare(
            `INSERT INTO job_steps (id, job_id, step_number, name, side_effect_class, status, execution_count, updated_at)
             VALUES (?, ?, ?, ?, ?, 'pending', 0, ?)`
          )
          .run(`stp_${crypto.randomUUID().slice(0, 12)}`, jobId, s.stepNumber, s.name, s.sideEffectClass, now);
      }

      appendAudit(this.db, {
        actor: 'runtime',
        action: 'job.created',
        entityType: 'job',
        entityId: jobId,
        payload: { title: input.title, targetUrl: input.targetUrl, sinkUrl }
      });

      const row = this.db.sqlite.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<string, unknown>;
      return mapJobRow(row);
    });
  }

  /**
   * Executes or resumes a durable job strictly from its first non-completed step.
   * Completed steps are NEVER replayed (execution_count stays 1 across crashes/restarts).
   */
  public async runOrResumeJob(
    jobId: string,
    opts?: { simulateCrashAfterStep?: number | null }
  ): Promise<JobRecord> {
    const steps = (
      this.db.sqlite
        .prepare('SELECT * FROM job_steps WHERE job_id = ? ORDER BY step_number ASC')
        .all(jobId) as Array<Record<string, unknown>>
    ).map(mapStepRow);

    if (steps.length === 0) throw new Error(`Job not found: ${jobId}`);

    for (const step of steps) {
      // Durable checkpoint invariant: skip already-completed steps (ZERO replay!)
      if (step.status === 'completed') {
        continue;
      }

      // Step 4 is only executed through approveAndExecuteIntent() after human sign-off
      if (step.stepNumber === 4) {
        break;
      }

      const now = new Date().toISOString();
      this.db.withImmediateTx(() => {
        this.db.sqlite
          .prepare(`UPDATE jobs SET status = 'running', current_step = ?, last_error = NULL, updated_at = ? WHERE id = ?`)
          .run(step.stepNumber, now, jobId);
        this.db.sqlite
          .prepare(
            `UPDATE job_steps
             SET status = 'running', execution_count = execution_count + 1,
                 started_at = COALESCE(started_at, ?), last_error = NULL, updated_at = ?
             WHERE id = ?`
          )
          .run(now, now, step.id);
      });

      try {
        if (step.stepNumber === 1) {
          const jobRow = this.db.sqlite.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<string, unknown>;
          const fetched = await fetchTargetPage(String(jobRow.target_url), this.config);

          if (fetched.statusCode >= 500) {
            throw new Error(`Target portal returned HTTP ${fetched.statusCode} (transient gateway error)`);
          }

          const doneAt = new Date().toISOString();
          this.db.withImmediateTx(() => {
            this.db.sqlite
              .prepare(
                `UPDATE jobs SET dom_sha256 = ?, raw_html = ?, browser_engine_used = ?, updated_at = ? WHERE id = ?`
              )
              .run(fetched.domSha256, fetched.html, fetched.engineUsed, doneAt, jobId);
            this.db.sqlite
              .prepare(
                `UPDATE job_steps SET status = 'completed', checkpoint_json = ?, completed_at = ?, updated_at = ? WHERE id = ?`
              )
              .run(
                JSON.stringify({
                  statusCode: fetched.statusCode,
                  domSha256: fetched.domSha256,
                  htmlBytes: fetched.html.length,
                  engineUsed: fetched.engineUsed
                }),
                doneAt,
                doneAt,
                step.id
              );
            appendAudit(this.db, {
              actor: `browser:${fetched.engineUsed}`,
              action: 'step.checkpoint_persisted',
              entityType: 'job_step',
              entityId: step.id,
              payload: { jobId, stepNumber: 1, domSha256: fetched.domSha256, statusCode: fetched.statusCode }
            });
          });
        } else if (step.stepNumber === 2) {
          const jobRow = this.db.sqlite.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<string, unknown>;
          const html = String(jobRow.raw_html ?? '');
          const domSha = String(jobRow.dom_sha256 ?? '');
          const { report, rows } = runDomFirewallAndExtract(html, String(jobRow.target_url), domSha);

          const doneAt = new Date().toISOString();
          this.db.withImmediateTx(() => {
            this.db.sqlite
              .prepare(
                `UPDATE jobs
                 SET firewall_clean = ?, firewall_findings_json = ?, extracted_rows_json = ?, updated_at = ?
                 WHERE id = ?`
              )
              .run(report.clean ? 1 : 0, JSON.stringify(report.findings), JSON.stringify(rows), doneAt, jobId);

            this.db.sqlite
              .prepare(
                `UPDATE job_steps SET status = 'completed', checkpoint_json = ?, completed_at = ?, updated_at = ? WHERE id = ?`
              )
              .run(
                JSON.stringify({
                  extractedCount: rows.length,
                  firewallClean: report.clean,
                  quarantinedCount: report.quarantinedCount
                }),
                doneAt,
                doneAt,
                step.id
              );

            appendAudit(this.db, {
              actor: report.clean ? 'extractor' : 'dom_firewall',
              action: report.clean ? 'step.extracted_clean' : 'firewall.dom_injection_quarantined',
              entityType: 'job_step',
              entityId: step.id,
              payload: {
                jobId,
                extractedCount: rows.length,
                quarantinedCount: report.quarantinedCount,
                rules: report.findings.map((f) => f.rule)
              }
            });
          });
        } else if (step.stepNumber === 3) {
          const doneAt = new Date().toISOString();
          this.db.withImmediateTx(() => {
            const jobRow = this.db.sqlite.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<string, unknown>;
            const step4 = this.db.sqlite
              .prepare('SELECT id FROM job_steps WHERE job_id = ? AND step_number = 4')
              .get(jobId) as { id: string };

            const payload = {
              jobId,
              title: String(jobRow.title),
              sourceUrl: String(jobRow.target_url),
              domSha256: String(jobRow.dom_sha256 ?? ''),
              firewallClean: Number(jobRow.firewall_clean) === 1,
              rows: JSON.parse(String(jobRow.extracted_rows_json || '[]'))
            };
            const payloadJson = JSON.stringify(payload);
            const paramsSha256 = sha256Hex(payloadJson);
            const intentId = `int_${crypto.randomUUID().slice(0, 12)}`;

            this.db.sqlite
              .prepare(
                `INSERT INTO call_intents (
                   id, job_id, step_id, action_name, target_url, payload_json, params_sha256,
                   status, created_at, updated_at
                 ) VALUES (?, ?, ?, 'external_webhook_sink', ?, ?, ?, 'pending_approval', ?, ?)`
              )
              .run(intentId, jobId, step4.id, String(jobRow.sink_url), payloadJson, paramsSha256, doneAt, doneAt);

            this.db.sqlite
              .prepare(
                `UPDATE job_steps SET status = 'completed', checkpoint_json = ?, completed_at = ?, updated_at = ? WHERE id = ?`
              )
              .run(JSON.stringify({ intentId, paramsSha256 }), doneAt, doneAt, step.id);

            this.db.sqlite
              .prepare(`UPDATE job_steps SET status = 'awaiting_approval', updated_at = ? WHERE id = ?`)
              .run(doneAt, step4.id);

            this.db.sqlite
              .prepare(`UPDATE jobs SET status = 'awaiting_approval', current_step = 4, updated_at = ? WHERE id = ?`)
              .run(doneAt, jobId);

            appendAudit(this.db, {
              actor: 'call_intent_gate',
              action: 'intent.created_awaiting_approval',
              entityType: 'call_intent',
              entityId: intentId,
              payload: { jobId, paramsSha256, targetUrl: jobRow.sink_url }
            });
          });
        }

        // Chaos test hook: simulate worker crash right after persisting checkpoint!
        if (opts?.simulateCrashAfterStep && step.stepNumber === opts.simulateCrashAfterStep) {
          const crashAt = new Date().toISOString();
          this.db.withImmediateTx(() => {
            this.db.sqlite
              .prepare(`UPDATE jobs SET status = 'paused_on_error', last_error = ?, updated_at = ? WHERE id = ?`)
              .run(`Simulated worker crash right after Step ${step.stepNumber} checkpoint`, crashAt, jobId);
            appendAudit(this.db, {
              actor: 'chaos_injector',
              action: 'worker.simulated_crash',
              entityType: 'job',
              entityId: jobId,
              payload: { crashedAfterStep: step.stepNumber }
            });
          });
          break;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const failAt = new Date().toISOString();
        this.db.withImmediateTx(() => {
          this.db.sqlite
            .prepare(`UPDATE job_steps SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`)
            .run(msg, failAt, step.id);
          this.db.sqlite
            .prepare(`UPDATE jobs SET status = 'paused_on_error', last_error = ?, updated_at = ? WHERE id = ?`)
            .run(msg, failAt, jobId);
          appendAudit(this.db, {
            actor: 'runtime',
            action: 'step.failed_recoverable',
            entityType: 'job_step',
            entityId: step.id,
            payload: { jobId, stepNumber: step.stepNumber, error: msg }
          });
        });
        break;
      }
    }

    const updated = this.db.sqlite.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId) as Record<string, unknown>;
    return mapJobRow(updated);
  }

  /**
   * Approves and executes a Call Intent with cryptographic parameter integrity check.
   * 1. Re-hashes payload_json and compares against params_sha256 -> blocks tampering!
   * 2. Sends HTTP POST with X-Call-Intent-Id & X-Call-Intent-Hash.
   * 3. If network times out without explicit 2xx receipt -> locks into UNCERTAIN (never blind-retries).
   */
  public async approveAndExecuteIntent(
    intentId: string,
    approvedBy = 'operator'
  ): Promise<CallIntentRecord> {
    const now = new Date().toISOString();
    // Atomically verify hash AND transition pending_approval -> approved inside BEGIN IMMEDIATE.
    // This eliminates race-condition double-spends when 10+ concurrent approval requests hit at once!
    const claimed = this.db.withImmediateTx(() => {
      const fresh = this.db.sqlite.prepare('SELECT * FROM call_intents WHERE id = ?').get(intentId) as
        | Record<string, unknown>
        | undefined;
      if (!fresh) throw new Error(`Call Intent not found: ${intentId}`);
      if (fresh.status !== 'pending_approval') {
        throw new Error(`DOUBLE_SPEND_BLOCKED: Call Intent ${intentId} already in status '${fresh.status}'`);
      }

      const payloadJson = String(fresh.payload_json);
      const expectedHash = String(fresh.params_sha256);
      const actualHash = sha256Hex(payloadJson);

      if (actualHash !== expectedHash) {
        this.db.sqlite
          .prepare(
            `UPDATE call_intents
             SET status = 'tamper_blocked', last_error = ?, updated_at = ?
             WHERE id = ?`
          )
          .run(`INTENT_HASH_MISMATCH: expected ${expectedHash}, got ${actualHash}`, now, intentId);
        this.db.sqlite
          .prepare(`UPDATE job_steps SET status = 'blocked', last_error = 'INTENT_HASH_MISMATCH', updated_at = ? WHERE id = ?`)
          .run(now, String(fresh.step_id));
        this.db.sqlite
          .prepare(`UPDATE jobs SET status = 'failed', last_error = 'INTENT_HASH_MISMATCH', updated_at = ? WHERE id = ?`)
          .run(now, String(fresh.job_id));
        appendAudit(this.db, {
          actor: 'call_intent_gate',
          action: 'intent.tamper_blocked',
          entityType: 'call_intent',
          entityId: intentId,
          payload: { expectedHash, actualHash }
        });
        return { tampered: true as const, expectedHash, actualHash };
      }

      this.db.sqlite
        .prepare(`UPDATE call_intents SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ? AND status = 'pending_approval'`)
        .run(approvedBy, now, now, intentId);
      this.db.sqlite
        .prepare(`UPDATE job_steps SET status = 'running', execution_count = execution_count + 1, started_at = ?, updated_at = ? WHERE id = ?`)
        .run(now, now, String(fresh.step_id));

      return { tampered: false as const, fresh, payloadJson, expectedHash };
    });

    if (claimed.tampered) {
      throw new Error(`INTENT_HASH_MISMATCH: Call Intent payload was tampered after creation!`);
    }

    const { fresh: row, payloadJson, expectedHash } = claimed;

    // Respect Global External Sink Kill Switch (route non-local URLs to sandbox sink when disabled)
    const rawTarget = String(row.target_url);
    const isLocalSandbox = rawTarget.includes('/sandbox-portal/');
    const effectiveTarget =
      this.config.EXTERNAL_SINK_ENABLED || isLocalSandbox ? rawTarget : `${this.getBaseUrl()}/sandbox-portal/sink`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.EXTERNAL_SINK_TIMEOUT_MS);

    try {
      const res = await fetch(effectiveTarget, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Call-Intent-Id': intentId,
          'X-Call-Intent-Hash': expectedHash,
          'Idempotency-Key': `orbit:${intentId}`
        },
        body: payloadJson,
        signal: controller.signal
      });

      const doneAt = new Date().toISOString();
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        this.db.withImmediateTx(() => {
          this.db.sqlite
            .prepare(`UPDATE call_intents SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`)
            .run(`Sink HTTP ${res.status}: ${text.slice(0, 180)}`, doneAt, intentId);
          this.db.sqlite
            .prepare(`UPDATE job_steps SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`)
            .run(`Sink HTTP ${res.status}`, doneAt, String(row.step_id));
          this.db.sqlite
            .prepare(`UPDATE jobs SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`)
            .run(`Sink HTTP ${res.status}`, doneAt, String(row.job_id));
        });
      } else {
        const receipt = await res.json().catch(() => ({ ok: true }));
        this.db.withImmediateTx(() => {
          this.db.sqlite
            .prepare(`UPDATE call_intents SET status = 'executed', receipt_json = ?, updated_at = ? WHERE id = ?`)
            .run(JSON.stringify(receipt), doneAt, intentId);
          this.db.sqlite
            .prepare(`UPDATE job_steps SET status = 'completed', checkpoint_json = ?, completed_at = ?, updated_at = ? WHERE id = ?`)
            .run(JSON.stringify({ effectiveTarget, receipt }), doneAt, doneAt, String(row.step_id));
          this.db.sqlite
            .prepare(`UPDATE jobs SET status = 'completed', last_error = NULL, updated_at = ? WHERE id = ?`)
            .run(doneAt, String(row.job_id));
          appendAudit(this.db, {
            actor: approvedBy,
            action: 'intent.approved_and_executed',
            entityType: 'call_intent',
            entityId: intentId,
            payload: { effectiveTarget, paramsSha256: expectedHash }
          });
        });
      }
    } catch (err) {
      // Timeout / socket abort during external side-effect -> LOCK UNCERTAIN (never blind-retry!)
      const doneAt = new Date().toISOString();
      const errMsg = `Ambiguous external sink outcome (locked UNCERTAIN): ${err instanceof Error ? err.message : String(err)}`;
      this.db.withImmediateTx(() => {
        this.db.sqlite
          .prepare(`UPDATE call_intents SET status = 'uncertain', last_error = ?, updated_at = ? WHERE id = ?`)
          .run(errMsg, doneAt, intentId);
        this.db.sqlite
          .prepare(`UPDATE job_steps SET status = 'uncertain', last_error = ?, updated_at = ? WHERE id = ?`)
          .run(errMsg, doneAt, String(row.step_id));
        this.db.sqlite
          .prepare(`UPDATE jobs SET status = 'uncertain', last_error = ?, updated_at = ? WHERE id = ?`)
          .run(errMsg, doneAt, String(row.job_id));
        appendAudit(this.db, {
          actor: 'runtime',
          action: 'intent.locked_uncertain',
          entityType: 'call_intent',
          entityId: intentId,
          payload: { effectiveTarget, error: errMsg }
        });
      });
    } finally {
      clearTimeout(timer);
    }

    const updated = this.db.sqlite.prepare('SELECT * FROM call_intents WHERE id = ?').get(intentId) as Record<
      string,
      unknown
    >;
    return mapIntentRow(updated);
  }
}
