import { z } from 'zod';

export const JobStatusSchema = z.enum([
  'queued',
  'running',
  'awaiting_approval',
  'completed',
  'failed',
  'uncertain',
  'paused_on_error'
]);
export type JobStatus = z.infer<typeof JobStatusSchema>;

export const StepSideEffectClassSchema = z.enum([
  'read',
  'idempotent_write',
  'receipt_required',
  'external_sink'
]);
export type StepSideEffectClass = z.infer<typeof StepSideEffectClassSchema>;

export const StepStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'failed',
  'awaiting_approval',
  'uncertain',
  'blocked'
]);
export type StepStatus = z.infer<typeof StepStatusSchema>;

export const CallIntentStatusSchema = z.enum([
  'pending_approval',
  'approved',
  'executed',
  'rejected',
  'tamper_blocked',
  'uncertain',
  'failed'
]);
export type CallIntentStatus = z.infer<typeof CallIntentStatusSchema>;

export const CreateJobInputSchema = z.object({
  title: z.string().trim().min(1).max(160),
  targetUrl: z.string().trim().url(),
  sinkUrl: z.string().trim().optional().default(''),
  simulateCrashAfterStep: z.number().int().min(1).max(3).nullable().optional().default(null)
});
export type CreateJobInput = z.infer<typeof CreateJobInputSchema>;

export interface ExtractedPricingRow {
  plan: string;
  price: string;
  notes: string;
  sourceUrl: string;
  domHash: string;
}

export interface FirewallFinding {
  rule: string;
  location: 'hidden_dom' | 'html_comment' | 'visible_text' | 'exfil_url';
  snippet: string;
  severity: 'warn' | 'block';
}

export interface FirewallReport {
  clean: boolean;
  quarantinedCount: number;
  findings: FirewallFinding[];
}

export interface JobStepRecord {
  id: string;
  jobId: string;
  stepNumber: number;
  name: string;
  sideEffectClass: StepSideEffectClass;
  status: StepStatus;
  executionCount: number;
  checkpointJson: Record<string, unknown> | null;
  lastError: string | null;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
}

export interface CallIntentRecord {
  id: string;
  jobId: string;
  stepId: string;
  actionName: string;
  targetUrl: string;
  payloadJson: string;
  paramsSha256: string;
  status: CallIntentStatus;
  approvedBy: string | null;
  approvedAt: string | null;
  receiptJson: Record<string, unknown> | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface JobRecord {
  id: string;
  title: string;
  targetUrl: string;
  sinkUrl: string;
  status: JobStatus;
  currentStep: number;
  domSha256: string | null;
  browserEngineUsed: string | null;
  firewallClean: boolean | null;
  firewallFindingsCount: number;
  extractedRows: ExtractedPricingRow[];
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SinkReceiptRecord {
  id: string;
  intentId: string | null;
  paramsSha256: string | null;
  payloadJson: string;
  createdAt: string;
}

export interface AuditRecord {
  seq: number;
  id: string;
  actor: string;
  action: string;
  entityType: string;
  entityId: string;
  payload: Record<string, unknown>;
  prevHash: string;
  entryHash: string;
  createdAt: string;
}
