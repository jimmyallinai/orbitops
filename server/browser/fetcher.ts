import crypto from 'node:crypto';
import fs from 'node:fs';
import type { OrbitConfig } from '../config.js';

export interface FetchPageResult {
  statusCode: number;
  html: string;
  domSha256: string;
  engineUsed: 'playwright' | 'http';
}

function findLocalChromium(explicitPath: string): string | null {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;

  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
          ]
        : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'];

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/**
 * Fetches a live URL using real Playwright Headless Chromium when available
 * (auto-detecting local Edge/Chrome via playwright-core with zero 300MB download),
 * or clean HTTP DOM fetch when BROWSER_ENGINE=http or no browser binary is present.
 */
export async function fetchTargetPage(
  url: string,
  config: OrbitConfig
): Promise<FetchPageResult> {
  if (config.BROWSER_ENGINE !== 'http') {
    const execPath = findLocalChromium(config.CHROMIUM_EXECUTABLE_PATH);
    if (execPath) {
      try {
        const pw = await import('playwright-core');
        const browser = await pw.chromium.launch({
          executablePath: execPath,
          headless: true,
          args: ['--no-sandbox', '--disable-gpu']
        });
        try {
          const context = await browser.newContext();
          const page = await context.newPage();
          const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 10000 });
          const statusCode = response?.status() ?? 200;
          const html = await page.content();
          const domSha256 = crypto.createHash('sha256').update(html).digest('hex');
          return { statusCode, html, domSha256, engineUsed: 'playwright' };
        } finally {
          await browser.close();
        }
      } catch (err) {
        if (config.BROWSER_ENGINE === 'playwright') {
          throw err;
        }
        // In "auto" mode, fall through cleanly to HTTP DOM fetch
      }
    } else if (config.BROWSER_ENGINE === 'playwright') {
      throw new Error('BROWSER_ENGINE=playwright requested, but no Chromium/Edge binary found.');
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    const html = await res.text();
    const domSha256 = crypto.createHash('sha256').update(html).digest('hex');
    return {
      statusCode: res.status,
      html,
      domSha256,
      engineUsed: 'http'
    };
  } finally {
    clearTimeout(timer);
  }
}
