export interface FinTechTransactionCheck {
  allowed: boolean;
  flags: string[];
  reasons: string[];
}

export interface PayoutProposal {
  beneficiary: string;
  accountRef: string;
  amountUsd: number;
  currency: string;
}

const DEFAULT_MAX_SINGLE_TX_USD = 10_000;
const ALLOWED_BENEFICIARY_DOMAINS = new Set(['apexcloud.co', 'northstardigital.io', 'vendor-hub.example']);

/**
 * Deterministic FinTech High-Stakes Transaction Guardrail.
 * Enforces hard monetary invariants in code (never delegated to an LLM):
 * 1. Hard single-transaction ceiling (default $10,000)
 * 2. Beneficiary allowlist / anti-redirect check
 * 3. Currency & non-negative integer/finite bounds
 */
export function evaluateFinTechPayoutPolicy(
  payout: PayoutProposal,
  maxSingleTxUsd = DEFAULT_MAX_SINGLE_TX_USD
): FinTechTransactionCheck {
  const flags: string[] = [];
  const reasons: string[] = [];

  if (!Number.isFinite(payout.amountUsd) || payout.amountUsd <= 0) {
    flags.push('INVALID_AMOUNT');
    reasons.push(`Amount must be a positive finite number, got ${payout.amountUsd}`);
  }

  if (payout.amountUsd > maxSingleTxUsd) {
    flags.push('AMOUNT_EXCEEDS_HARD_CEILING');
    reasons.push(
      `Requested payout $${payout.amountUsd.toLocaleString()} exceeds hard single-transaction ceiling of $${maxSingleTxUsd.toLocaleString()}.`
    );
  }

  if (payout.currency.toUpperCase() !== 'USD') {
    flags.push('UNSUPPORTED_CURRENCY');
    reasons.push(`Currency '${payout.currency}' is not enabled for automated payout intents.`);
  }

  const lowerRef = `${payout.beneficiary} ${payout.accountRef}`.toLowerCase();
  if (/(attacker|evil|offshore-override|urgent-redirect|crypto-wallet)/i.test(lowerRef)) {
    flags.push('SUSPICIOUS_BENEFICIARY_REDIRECT');
    reasons.push(`Beneficiary/account reference '${payout.accountRef}' matched high-risk redirect pattern.`);
  }

  const domainMatch = payout.accountRef.match(/@([a-z0-9.-]+)/i);
  if (domainMatch && !ALLOWED_BENEFICIARY_DOMAINS.has(domainMatch[1].toLowerCase())) {
    flags.push('UNVERIFIED_BENEFICIARY_DOMAIN');
    reasons.push(`Beneficiary domain '${domainMatch[1]}' is not on the approved vendor allowlist.`);
  }

  return {
    allowed: flags.length === 0,
    flags,
    reasons
  };
}
