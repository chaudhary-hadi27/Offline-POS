'use strict';

/**
 * Trusted ONLINE date for the license calendar (T).
 *
 * The date comes from the HTTP "Date" header of a few big, well-run HTTPS sites (TLS-verified by
 * Node, so a PC with a wrong clock cannot fake it without breaking TLS). A result is believed only
 * when at least 2 sources return a date and those dates agree within AGREE_MS; the median is used.
 * One source, disagreement or no answer = null (the caller then does nothing). Nothing is sent to
 * these sites except a bare HEAD request: no cookies, no body, no customer data.
 */
const https = require('https');

// Sources. Change here only.
const ONLINE_TIME_URLS = ['https://www.google.com', 'https://www.cloudflare.com', 'https://www.microsoft.com'];
const SOURCE_TIMEOUT_MS = 5000; // per source; the sources are asked in parallel
const AGREE_MS = 120 * 1000; // two sources must agree within this
// This build's release date: an online date older than this is nonsense. Bump it at every release.
const APP_MIN_DATE = Date.UTC(2026, 10, 22);

/** HEAD <url>, return the server's Date header (epoch ms) or null. Never throws, never hangs. */
function fetchHttpDate(url, timeoutMs = SOURCE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let req = null;
    let timer = null;
    const finish = (v) => {
      clearTimeout(timer);
      resolve(v);
    };
    try {
      timer = setTimeout(() => {
        if (req) req.destroy();
        finish(null);
      }, timeoutMs);
      timer.unref?.();
      req = https.request(url, { method: 'HEAD', agent: false, timeout: timeoutMs }, (res) => {
        const t = Date.parse(res.headers.date || '');
        res.resume();
        finish(Number.isFinite(t) ? t : null);
      });
      req.on('timeout', () => {
        req.destroy();
        finish(null);
      });
      req.on('error', () => finish(null));
      req.end();
    } catch {
      finish(null);
    }
  });
}

/**
 * Ask every source in parallel and return the agreed time (epoch ms) or null.
 * `fetchOne(url, timeoutMs)` is injectable so tests never touch the network.
 */
async function resolveOnlineTime(fetchOne = fetchHttpDate, urls = ONLINE_TIME_URLS) {
  const got = await Promise.all(
    urls.map(async (u) => {
      try {
        const v = await fetchOne(u, SOURCE_TIMEOUT_MS);
        return Number.isFinite(v) ? v : null;
      } catch {
        return null;
      }
    }),
  );
  const ok = got.filter((v) => v !== null).sort((a, b) => a - b);
  let best = [];
  for (const start of ok) {
    const group = ok.filter((v) => v >= start && v - start <= AGREE_MS);
    if (group.length > best.length) best = group;
  }
  if (best.length < 2) return null;
  const mid = Math.floor(best.length / 2);
  return best.length % 2 ? best[mid] : Math.round((best[mid - 1] + best[mid]) / 2);
}

module.exports = { ONLINE_TIME_URLS, SOURCE_TIMEOUT_MS, AGREE_MS, APP_MIN_DATE, fetchHttpDate, resolveOnlineTime };
