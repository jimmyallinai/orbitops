import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  target_url TEXT NOT NULL,
  sink_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  current_step INTEGER NOT NULL DEFAULT 1,
  dom_sha256 TEXT,
  raw_html TEXT,
  browser_engine_used TEXT,
  firewall_clean INTEGER,
  firewall_findings_json TEXT NOT NULL DEFAULT '[]',
  extracted_rows_json TEXT NOT NULL DEFAULT '[]',
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_steps (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  step_number INTEGER NOT NULL,
  name TEXT NOT NULL,
  side_effect_class TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  execution_count INTEGER NOT NULL DEFAULT 0,
  checkpoint_json TEXT,
  last_error TEXT,
  started_at TEXT,
  completed_at TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(job_id, step_number)
);

CREATE INDEX IF NOT EXISTS idx_job_steps_job ON job_steps(job_id, step_number);

CREATE TABLE IF NOT EXISTS call_intents (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  step_id TEXT NOT NULL REFERENCES job_steps(id) ON DELETE CASCADE,
  action_name TEXT NOT NULL,
  target_url TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  params_sha256 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending_approval',
  approved_by TEXT,
  approved_at TEXT,
  receipt_json TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_call_intents_status ON call_intents(status, created_at);

CREATE TABLE IF NOT EXISTS sink_receipts (
  id TEXT PRIMARY KEY,
  intent_id TEXT,
  params_sha256 TEXT,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

export class OrbitDatabase {
  public readonly sqlite: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.sqlite = new DatabaseSync(dbPath);
    this.sqlite.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
    `);
    this.sqlite.exec(SCHEMA_SQL);
  }

  public withImmediateTx<T>(fn: () => T): T {
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      const res = fn();
      this.sqlite.exec('COMMIT');
      return res;
    } catch (err) {
      try {
        this.sqlite.exec('ROLLBACK');
      } catch {
        // ignore
      }
      throw err;
    }
  }

  public close(): void {
    this.sqlite.close();
  }
}
