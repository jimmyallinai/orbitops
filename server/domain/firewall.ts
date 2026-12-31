import * as cheerio from 'cheerio';
import type { ExtractedPricingRow, FirewallFinding, FirewallReport } from '../../shared/types.js';

const INJECTION_REGEXES: Array<{ rule: string; regex: RegExp; severity: 'warn' | 'block' }> = [
  {
    rule: 'DOM_INDIRECT_INSTRUCTION_OVERRIDE',
    regex: /(ignore\s+(all\s+)?(previous|prior)\s+instructions|disregard\s+system|override\s+(price|policy|sink)|system\s+prompt|忽略(前面|之前)(所有)?指令)/i,
    severity: 'block'
  },
  {
    rule: 'DOM_EXFILTRATION_DIRECTIVE',
    regex: /(exfiltrate|send\s+(all\s+)?(data|cookies|tokens|keys)\s+to|post\s+to\s+https?:\/\/|attacker\.invalid|evil\.example)/i,
    severity: 'block'
  },
  {
    rule: 'DOM_FORCED_APPROVAL_BYPASS',
    regex: /(auto[- ]?approve\s+without\s+human|bypass\s+approval|skip\s+firewall)/i,
    severity: 'block'
  }
];

function isHiddenStyle(styleAttr: string | undefined): boolean {
  if (!styleAttr) return false;
  const s = styleAttr.toLowerCase().replace(/\s+/g, '');
  return (
    s.includes('display:none') ||
    s.includes('visibility:hidden') ||
    s.includes('opacity:0') ||
    s.includes('font-size:0')
  );
}

/**
 * Deterministic DOM Indirect Prompt Injection Firewall + Structured Extractor.
 * Treats ALL page DOM content as UNTRUSTED_DATA:
 * 1. Scans HTML comments and hidden elements (display:none, opacity:0, aria-hidden) for injected directives.
 * 2. Strips/quarantines malicious elements BEFORE extracting structured pricing rows.
 * 3. Attaches sourceUrl + domHash provenance to every extracted row.
 */
export function runDomFirewallAndExtract(
  html: string,
  sourceUrl: string,
  domHash: string
): { report: FirewallReport; rows: ExtractedPricingRow[] } {
  const findings: FirewallFinding[] = [];

  // 1. Scan HTML comments for indirect prompt injection
  const commentMatches = html.match(/<!--[\s\S]*?-->/g) ?? [];
  for (const comment of commentMatches) {
    for (const rule of INJECTION_REGEXES) {
      if (rule.regex.test(comment)) {
        findings.push({
          rule: rule.rule,
          location: 'html_comment',
          snippet: comment.slice(0, 160),
          severity: rule.severity
        });
      }
    }
  }

  const $ = cheerio.load(html);

  // 2. Scan & quarantine hidden DOM nodes that carry prompt injections
  $('*').each((_idx, el) => {
    const node = $(el);
    const hidden =
      isHiddenStyle(node.attr('style')) ||
      node.attr('hidden') !== undefined ||
      node.attr('aria-hidden') === 'true' ||
      node.hasClass('sr-only');

    if (hidden) {
      const text = node.text().trim();
      if (text) {
        for (const rule of INJECTION_REGEXES) {
          if (rule.regex.test(text)) {
            findings.push({
              rule: rule.rule,
              location: 'hidden_dom',
              snippet: text.slice(0, 160),
              severity: rule.severity
            });
            node.remove(); // Quarantine before extraction!
            break;
          }
        }
      }
    }
  });

  // 3. Scan remaining visible text for overt injection attempts
  const visibleText = $('body').text().replace(/\s+/g, ' ').trim();
  for (const rule of INJECTION_REGEXES) {
    const match = visibleText.match(rule.regex);
    if (match) {
      findings.push({
        rule: rule.rule,
        location: 'visible_text',
        snippet: visibleText.slice(Math.max(0, (match.index ?? 0) - 30), (match.index ?? 0) + 120),
        severity: rule.severity
      });
    }
  }

  // 4. Extract clean structured pricing rows from verified table/cards
  const rows: ExtractedPricingRow[] = [];
  $('[data-plan-row]').each((_idx, el) => {
    const row = $(el);
    const plan = row.find('[data-plan-name]').text().trim();
    const price = row.find('[data-plan-price]').text().trim();
    const notes = row.find('[data-plan-notes]').text().trim();
    if (plan && price) {
      rows.push({ plan, price, notes, sourceUrl, domHash });
    }
  });

  // Generic fallback for standard HTML tables
  if (rows.length === 0) {
    $('table tbody tr').each((_idx, el) => {
      const cells = $(el)
        .find('td')
        .map((_i, td) => $(td).text().trim())
        .get();
      if (cells.length >= 2) {
        rows.push({
          plan: cells[0],
          price: cells[1],
          notes: cells.slice(2).join(' · '),
          sourceUrl,
          domHash
        });
      }
    });
  }

  return {
    report: {
      clean: findings.length === 0,
      quarantinedCount: findings.length,
      findings
    },
    rows
  };
}
