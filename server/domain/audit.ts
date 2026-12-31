import crypto from 'node:crypto';
import type { OrbitDatabase } from '../db/database.js';
import type { AuditRecord } from '../../shared/types.js';

export function appendAudit(
  db: OrbitDatabase,
  params: {
    actor: string;
    action: string;
    entityType: string;
    entityId: string;
    payload: Record<string, unknown>;
  }
): AuditRecord {
  const id = `aud_${crypto.randomUUID().slice(0, 12)}`;
  const createdAt = new Date().toISOString();
  const payloadJson = JSON.stringify(params.payload);

  const last = db.sqlite
    .prepare('SELECT entry_hash FROM audit_logs ORDER BY seq DESC LIMIT 1')
    .get() as { entry_hash: string } | undefined;

  const prevHash = last?.entry_hash ?? 'GENESIS';
  const entryHash = crypto
    .createHash('sha256')
    .update(`${prevHash}|${id}|${params.actor}|${params.action}|${params.entityType}|${params.entityId}|${payloadJson}|${createdAt}`)
    .digest('hex');

  const info = db.sqlite
    .prepare(
      `INSERT INTO audit_logs (id, actor, action, entity_type, entity_id, payload_json, prev_hash, entry_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, params.actor, params.action, params.entityType, params.entityId, payloadJson, prevHash, entryHash, createdAt);

  return {
    seq: Number(info.lastInsertRowid),
    id,
    actor: params.actor,
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId,
    payload: params.payload,
    prevHash,
    entryHash,
    createdAt
  };
}

export function verifyAuditChain(db: OrbitDatabase): { valid: boolean; total: number; brokenAtSeq?: number } {
  const rows = db.sqlite.prepare('SELECT * FROM audit_logs ORDER BY seq ASC').all() as Array<Record<string, unknown>>;
  let expectedPrev = 'GENESIS';
  for (const r of rows) {
    if (String(r.prev_hash) !== expectedPrev) {
      return { valid: false, total: rows.length, brokenAtSeq: Number(r.seq) };
    }
    const recomputed = crypto
      .createHash('sha256')
      .update(
        `${r.prev_hash}|${r.id}|${r.actor}|${r.action}|${r.entity_type}|${r.entity_id}|${r.payload_json}|${r.created_at}`
      )
      .digest('hex');
    if (recomputed !== String(r.entry_hash)) {
      return { valid: false, total: rows.length, brokenAtSeq: Number(r.seq) };
    }
    expectedPrev = String(r.entry_hash);
  }
  return { valid: true, total: rows.length };
}
