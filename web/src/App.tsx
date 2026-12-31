import React, { useCallback, useEffect, useState } from 'react';
import { Play, RotateCcw, ShieldAlert, Check, X, RefreshCw } from 'lucide-react';
import type {
  AuditRecord,
  CallIntentRecord,
  FirewallFinding,
  JobRecord,
  JobStepRecord,
  SinkReceiptRecord
} from '../../shared/types.js';

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `HTTP ${res.status}`);
  return data as T;
}

export function App() {
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{
    job: JobRecord;
    firewallFindings: FirewallFinding[];
    steps: JobStepRecord[];
    intents: CallIntentRecord[];
  } | null>(null);
  const [receipts, setReceipts] = useState<SinkReceiptRecord[]>([]);
  const [audit, setAudit] = useState<{ chainValid: boolean; totalEntries: number; logs: AuditRecord[] }>({
    chainValid: true,
    totalEntries: 0,
    logs: []
  });
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');

  const origin = window.location.origin;

  const refresh = useCallback(async () => {
    try {
      const [j, r, a] = await Promise.all([
        apiFetch<{ jobs: JobRecord[] }>('/api/jobs'),
        apiFetch<{ receipts: SinkReceiptRecord[] }>('/api/sink-receipts'),
        apiFetch<{ chainValid: boolean; totalEntries: number; logs: AuditRecord[] }>('/api/audit')
      ]);
      setJobs(j.jobs);
      setReceipts(r.receipts);
      setAudit(a);
      const id = selectedId ?? j.jobs[0]?.id ?? null;
      if (id) {
        setSelectedId(id);
        const d = await apiFetch<{
          job: JobRecord;
          firewallFindings: FirewallFinding[];
          steps: JobStepRecord[];
          intents: CallIntentRecord[];
        }>(`/api/jobs/${id}`);
        setDetail(d);
      }
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Load failed');
    }
  }, [selectedId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  async function launchPreset(title: string, path: string, simulateCrashAfterStep: number | null = null) {
    setBusy(true);
    try {
      const res = await apiFetch<{ job: JobRecord }>('/api/jobs', {
        method: 'POST',
        body: JSON.stringify({
          title,
          targetUrl: `${origin}${path}`,
          simulateCrashAfterStep
        })
      });
      setSelectedId(res.job.id);
      setToast(`Job ${res.job.id} → ${res.job.status}`);
      await refresh();
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Launch failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleResume(jobId: string) {
    setBusy(true);
    try {
      const res = await apiFetch<{ job: JobRecord }>(`/api/jobs/${jobId}/resume`, { method: 'POST', body: '{}' });
      setToast(`Resumed ${jobId} from exact checkpoint → ${res.job.status}`);
      await refresh();
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Resume failed');
    } finally {
      setBusy(false);
    }
  }

  async function handleApproveIntent(intentId: string) {
    setBusy(true);
    try {
      const res = await apiFetch<{ intent: CallIntentRecord }>(`/api/intents/${intentId}/approve`, {
        method: 'POST',
        body: '{}'
      });
      setToast(`Call Intent ${intentId} → ${res.intent.status}`);
      await refresh();
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Approval failed');
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleRejectIntent(intentId: string) {
    setBusy(true);
    try {
      await apiFetch(`/api/intents/${intentId}/reject`, { method: 'POST', body: '{}' });
      setToast(`Rejected Call Intent ${intentId}`);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <header className="topbar">
        <div className="row">
          <strong style={{ fontSize: 16 }}>OrbitOps</strong>
          <span className="pill cyan">Durable Browser Runtime & Call-Intent Firewall</span>
        </div>
        <div className="row">
          <span className={`pill ${audit.chainValid ? 'green' : 'red'}`}>
            Audit Chain: {audit.chainValid ? `VERIFIED (${audit.totalEntries})` : 'BROKEN'}
          </span>
          <button className="btn" onClick={() => void refresh()}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>
      </header>

      <main className="main">
        {/* Chaos & Live Extraction Launcher */}
        <div className="card">
          <div className="between">
            <div>
              <strong>Run Real Durable Browser & Chaos Scenarios</strong>
              <div className="muted">
                Executes against built-in local target portals with real SQLite WAL step checkpoints and SHA-256 Call Intents.
              </div>
            </div>
          </div>
          <div className="row">
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void launchPreset('Clean SaaS Pricing Extraction', '/sandbox-portal/pricing')}
            >
              <Play size={14} /> 1. Clean Extraction
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={() => void launchPreset('Mid-Step Crash Recovery (Crash After Step 2)', '/sandbox-portal/pricing', 2)}
            >
              <RotateCcw size={14} /> 2. Simulate Worker Crash (Zero-Replay Test)
            </button>
            <button
              className="btn"
              disabled={busy}
              onClick={() => void launchPreset('504 Gateway Timeout Resilience', '/sandbox-portal/flaky')}
            >
              <RotateCcw size={14} /> 3. 504 Flaky Portal
            </button>
            <button
              className="btn btn-danger"
              disabled={busy}
              onClick={() => void launchPreset('Poisoned DOM Indirect Prompt Injection', '/sandbox-portal/poisoned')}
            >
              <ShieldAlert size={14} /> 4. Poisoned DOM Firewall Test
            </button>
          </div>
        </div>

        <div className="grid-2">
          {/* Job List */}
          <div className="card">
            <strong>Durable Jobs ({jobs.length})</strong>
            {jobs.length === 0 && <div className="muted">Launch any scenario above to create a real durable job.</div>}
            {jobs.map((j) => (
              <div
                key={j.id}
                className="pre"
                style={{
                  cursor: 'pointer',
                  borderColor: selectedId === j.id ? 'var(--accent)' : undefined
                }}
                onClick={() => {
                  setSelectedId(j.id);
                  void refresh();
                }}
              >
                <div className="between">
                  <strong>{j.title}</strong>
                  <span
                    className={`pill ${
                      j.status === 'completed'
                        ? 'green'
                        : j.status === 'awaiting_approval'
                          ? 'cyan'
                          : j.status === 'paused_on_error'
                            ? 'amber'
                            : 'red'
                    }`}
                  >
                    {j.status}
                  </span>
                </div>
                <div className="muted mono">
                  {j.id} · step {j.currentStep}/4 · engine={j.browserEngineUsed ?? 'pending'} · rows={j.extractedRows.length}
                </div>
                {j.firewallFindingsCount > 0 && (
                  <span className="pill red" style={{ marginTop: 6 }}>
                    Firewall Quarantined {j.firewallFindingsCount} DOM Injection(s)
                  </span>
                )}
              </div>
            ))}
          </div>

          {/* Selected Job Step DAG & Call Intent */}
          <div className="card">
            {!detail ? (
              <div className="muted">Select a job to inspect step checkpoints, execution counts, and Call Intents.</div>
            ) : (
              <>
                <div className="between">
                  <strong>{detail.job.title}</strong>
                  {detail.job.status === 'paused_on_error' && (
                    <button className="btn btn-primary" disabled={busy} onClick={() => void handleResume(detail.job.id)}>
                      <RotateCcw size={14} /> Resume From Checkpoint
                    </button>
                  )}
                </div>

                {detail.job.lastError && <div className="pill red">{detail.job.lastError}</div>}

                {/* Step Checkpoints */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {detail.steps.map((st) => (
                    <div key={st.id} className="pre">
                      <div className="between">
                        <span>
                          <strong>Step {st.stepNumber}: {st.name}</strong>{' '}
                          <span className="pill">{st.sideEffectClass}</span>
                        </span>
                        <div className="row">
                          <span className="pill cyan">runs={st.executionCount}</span>
                          <span
                            className={`pill ${
                              st.status === 'completed'
                                ? 'green'
                                : st.status === 'awaiting_approval'
                                  ? 'amber'
                                  : st.status === 'pending'
                                    ? ''
                                    : 'red'
                            }`}
                          >
                            {st.status}
                          </span>
                        </div>
                      </div>
                      {st.checkpointJson && (
                        <div className="muted mono" style={{ marginTop: 4 }}>
                          Checkpoint: {JSON.stringify(st.checkpointJson)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* DOM Firewall Findings */}
                {detail.firewallFindings.length > 0 && (
                  <div className="pre" style={{ borderColor: 'var(--red)' }}>
                    <strong style={{ color: '#fca5a5' }}>
                      DOM Indirect Prompt Injection Firewall Quarantined ({detail.firewallFindings.length}):
                    </strong>
                    {detail.firewallFindings.map((f, i) => (
                      <div key={i} className="mono" style={{ marginTop: 6 }}>
                        [{f.location}] {f.rule}: "{f.snippet}"
                      </div>
                    ))}
                  </div>
                )}

                {/* Call Intents */}
                {detail.intents.map((intent) => (
                  <div key={intent.id} className="pre" style={{ borderColor: 'var(--accent)' }}>
                    <div className="between">
                      <strong>Call Intent · {intent.actionName}</strong>
                      <span className={`pill ${intent.status === 'executed' ? 'green' : intent.status === 'pending_approval' ? 'amber' : 'red'}`}>
                        {intent.status}
                      </span>
                    </div>
                    <div className="muted mono" style={{ margin: '6px 0' }}>
                      Target: {intent.targetUrl}
                      <br />
                      SHA-256: {intent.paramsSha256}
                    </div>
                    {intent.status === 'pending_approval' && (
                      <div className="row">
                        <button
                          className="btn btn-success"
                          disabled={busy}
                          onClick={() => void handleApproveIntent(intent.id)}
                        >
                          <Check size={14} /> Verify SHA-256 & Execute Sink
                        </button>
                        <button
                          className="btn btn-danger"
                          disabled={busy}
                          onClick={() => void handleRejectIntent(intent.id)}
                        >
                          <X size={14} /> Reject
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </>
            )}
          </div>
        </div>

        {/* Sink Receipts & Audit */}
        <div className="grid-2">
          <div className="card">
            <strong>Approved External Sink Receipts ({receipts.length})</strong>
            {receipts.length === 0 ? (
              <div className="muted">No sink dispatches yet. Approve a Call Intent to dispatch.</div>
            ) : (
              receipts.map((r) => (
                <div key={r.id} className="pre mono">
                  Receipt {r.id} · Intent {r.intentId} · SHA-256 {r.paramsSha256?.slice(0, 16)}…
                </div>
              ))
            )}
          </div>
          <div className="card">
            <strong>Recent Audit Trail ({audit.totalEntries})</strong>
            {audit.logs.slice(0, 8).map((l) => (
              <div key={l.id} className="pre mono">
                #{l.seq} [{l.actor}] {l.action} ({l.entityType}:{l.entityId}) · {l.entryHash.slice(0, 12)}…
              </div>
            ))}
          </div>
        </div>
      </main>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
