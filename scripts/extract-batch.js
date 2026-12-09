'use strict';

/**
 * Batch news extraction for Musbat Media with cross-source + cross-run de-duplication.
 *
 * Usage:
 *   node scripts/extract-batch.js --max 20 --total 40 --enrich \
 *        https://jang.com.pk/category/latest-news https://www.nawaiwaqt.com.pk/ https://dailykhabrain.com.pk/
 *
 * Flags:
 *   --max <n>        max items per source (default 20)
 *   --total <n>      max items after de-duplication (default 40)
 *   --days <n>       drop items older than n days when enough fresh ones exist (default 2, 0 = off)
 *   --history <p>    persistent seen-titles file (default output/seen-news.json)
 *   --no-history     ignore + do not update the history file
 *   --out <p>        JSON result path (default output/extract-batch.json)
 *   --enrich         fetch article pages for missing image/summary (slower)
 *   --json           print JSON only
 */

const fs = require('fs');
const path = require('path');
const { extractListing, fetchHtml } = require('../lib/extract');
const { isNewsTitle } = require('../lib/urdu');
const { cleanText, truncate } = require('../lib/util');

const ROOT = path.join(__dirname, '..');

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : fallback;
}

function hasFlag(name) {
  return process.argv.includes(name);
}

function resolvePath(value, fallback) {
  const target = value || fallback;
  return path.isAbsolute(target) ? target : path.join(ROOT, target);
}

const MAX_PER_SOURCE = Number(argValue('--max', 20));
const MAX_TOTAL = Number(argValue('--total', 40));
const MAX_AGE_DAYS = Number(argValue('--days', 2));
const HISTORY_PATH = resolvePath(argValue('--history', 'output/seen-news.json'));
const OUT_PATH = resolvePath(argValue('--out', 'output/extract-batch.json'));
const USE_HISTORY = !hasFlag('--no-history');
const ENRICH = hasFlag('--enrich');
const JSON_ONLY = hasFlag('--json');

const URLs = process.argv.slice(2).filter((a) => /^https?:\/\//i.test(a));
if (!URLs.length) {
  console.error('Usage: node scripts/extract-batch.js [--max 20] [--total 40] [--enrich] <url> [url...]');
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/*  Source labels                                                      */
/* ------------------------------------------------------------------ */

const SOURCE_LABELS = [
  { test: /(^|\.)jang\.com\.pk$/i, name: 'روزنامہ جنگ', english: 'Daily Jang' },
  { test: /(^|\.)nawaiwaqt\.com\.pk$/i, name: 'روزنامہ نوائے وقت', english: 'Nawaiwaqt' },
  { test: /(^|\.)dailykhabrain\.com\.pk$/i, name: 'روزنامہ خبریں', english: 'Daily Khabrain' },
  { test: /(^|\.)bbc\.(com|co\.uk)$/i, name: 'بی بی سی اردو', english: 'BBC Urdu' }
];

function sourceLabel(item) {
  const host = String(item.source || '').replace(/^www\./i, '').toLowerCase();
  const hit = SOURCE_LABELS.find((s) => s.test.test(host));
  if (hit) return hit.name;
  const raw = cleanText(item.sourceName || '');
  if (!raw || /^welcome to/i.test(raw) || raw.length > 40) {
    return hit ? hit.name : host;
  }
  return raw;
}

/* ------------------------------------------------------------------ */
/*  Normalisation + similarity                                         */
/* ------------------------------------------------------------------ */

const STOP = new Set([
  'کا', 'کی', 'کے', 'میں', 'سے', 'نے', 'کو', 'پر', 'ہے', 'ہیں', 'اور', 'یہ', 'وہ',
  'ایک', 'دو', 'بھی', 'تو', 'ہو', 'ہوا', 'ہوئی', 'گیا', 'گئی', 'دی', 'دیا', 'کیا',
  'کر', 'کرنے', 'کرنا', 'لیے', 'لیکن', 'جب', 'کہ', 'تک', 'اب', 'کیوں', 'کیسے',
  'the', 'a', 'an', 'of', 'in', 'on', 'to', 'and', 'for', 'with', 'at', 'by', 'from',
  'is', 'are', 'was', 'were', 'be', 'as', 'that', 'this', 'it', 'its'
]);

function tidyTitle(title) {
  return cleanText(title)
    .replace(/kéliye/gi, 'کے لیے')
    .replace(/\s+/g, ' ')
    .trim();
}

function titleTokens(title) {
  return tidyTitle(title)
    .toLowerCase()
    .replace(/[\u200b-\u200f\u202a-\u202e]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter((w) => w && w.length > 1 && !STOP.has(w));
}

function titleKey(title) {
  return titleTokens(title).join(' ').slice(0, 120);
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function canonicalUrl(raw) {
  try {
    const u = new URL(raw);
    u.hash = '';
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid']
      .forEach((k) => u.searchParams.delete(k));
    let p = u.pathname.replace(/\/+$/, '');
    if (p.endsWith('/amp')) p = p.slice(0, -4);
    return `${u.hostname.replace(/^www\./i, '').toLowerCase()}${p}`.toLowerCase();
  } catch {
    return String(raw || '').toLowerCase();
  }
}

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
};

function itemDate(item) {
  const raw = `${item.url || ''} ${item.published || ''}`;
  let m = raw.match(/\/(20\d{2})\/(\d{1,2})\/(\d{1,2})(?:\/|$)/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = raw.match(/\/(\d{1,2})-([A-Za-z]{3})-(20\d{2})(?:\/|$)/);
  if (m) {
    const month = MONTHS[m[2].toLowerCase()];
    if (month !== undefined) return new Date(Number(m[3]), month, Number(m[1]));
  }
  if (item.published) {
    const parsed = new Date(item.published);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return null;
}

/* Local calendar date (never UTC — toISOString would shift the day in GMT+5). */
function isoLocal(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/* ------------------------------------------------------------------ */
/*  Fetch with browser fallback for JS challenges                      */
/* ------------------------------------------------------------------ */

let browserFetcher = null;
let browserUsed = 0;

async function smartFetch(target, timeout) {
  try {
    return await fetchHtml(target, timeout || 15000);
  } catch (error) {
    const blocked = /HTTP (403|429|503)/.test(error.message) || /challenge/i.test(error.message);
    if (!blocked) throw error;
    if (!browserFetcher) browserFetcher = require('../lib/browser-fetch');
    browserUsed += 1;
    return browserFetcher.browserFetchHtml(target, Math.max(timeout || 15000, 45000));
  }
}

/* ------------------------------------------------------------------ */
/*  History (cross-run de-duplication)                                 */
/* ------------------------------------------------------------------ */

function loadHistory() {
  if (!USE_HISTORY) return { titles: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8'));
    const titles = Array.isArray(raw) ? raw : (raw.titles || []);
    return { titles };
  } catch {
    return { titles: [] };
  }
}

function saveHistory(history, newItems) {
  if (!USE_HISTORY) return;
  const stamp = new Date().toISOString();
  const merged = [
    ...history.titles,
    ...newItems.map((i) => ({ title: i.title, url: i.url, source: i.sourceName, seenAt: stamp }))
  ];
  const seen = new Set();
  const trimmed = merged
    .filter((entry) => {
      const t = typeof entry === 'string' ? entry : entry.title || '';
      const k = titleKey(t);
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(-4000);
  fs.mkdirSync(path.dirname(HISTORY_PATH), { recursive: true });
  fs.writeFileSync(HISTORY_PATH, JSON.stringify({ updatedAt: stamp, titles: trimmed }, null, 2), 'utf8');
}

/* ------------------------------------------------------------------ */
/*  Main                                                               */
/* ------------------------------------------------------------------ */

(async () => {
  const started = Date.now();

  /* Extract each source independently: extractFromUrls applies a single global
     cap, which lets the first source consume the whole budget. */
  const perSourceResults = await Promise.all(URLs.map(async (url) => {
    try {
      const listing = await extractListing(url, {
        maxItems: MAX_PER_SOURCE,
        enrich: ENRICH,
        fetcher: smartFetch
      });
      return { url, listing };
    } catch (error) {
      return { url, error };
    }
  }));

  const warnings = [];
  const sourceSummary = [];
  const flat = [];
  for (const entry of perSourceResults) {
    if (entry.error) {
      warnings.push(`${entry.url} — ${entry.error.message}`);
      sourceSummary.push({ url: entry.url, error: entry.error.message, count: 0 });
      continue;
    }
    sourceSummary.push({
      url: entry.url,
      pageType: entry.listing.pageType,
      siteName: entry.listing.siteName,
      count: entry.listing.items.length
    });
    for (const item of entry.listing.items) {
      flat.push({ ...item, listingSite: entry.listing.siteName, extractedFrom: entry.url });
    }
  }
  if (!flat.length) {
    throw new Error(warnings.join(' | ') || 'No news items were found on the supplied links.');
  }
  const result = { items: flat, warnings, sources: sourceSummary };

  const history = loadHistory();
  const historyTitles = history.titles.map((t) => (typeof t === 'string' ? t : t.title || ''));
  const historyKeys = new Set(historyTitles.map((t) => titleKey(t)));
  const historyTokens = historyTitles.map((t) => ({ title: t, tokens: new Set(titleTokens(t)) }));

  const kept = [];
  const seenUrls = new Set();
  const seenKeys = [];
  const perSource = new Map();
  const dropped = { duplicateInBatch: [], duplicateInHistory: [] };

  for (const item of result.items) {
    const urlKey = canonicalUrl(item.url);
    if (seenUrls.has(urlKey)) {
      dropped.duplicateInBatch.push({ reason: 'url', title: item.title, url: item.url });
      continue;
    }

    const title = tidyTitle(item.title);
    if (!isNewsTitle(title, item.listingSite || item.sourceName)) continue;
    const label = sourceLabel(item);
    if ((perSource.get(label) || 0) >= MAX_PER_SOURCE) continue;
    const tokens = new Set(titleTokens(title));
    const key = [...tokens].join(' ').slice(0, 120);

    let dupe = null;
    if (key && historyKeys.has(key)) {
      dupe = { reason: 'history', title, matched: 'exact title' };
    }
    if (!dupe) {
      for (const prior of seenKeys) {
        if (prior.key && prior.key === key) {
          dupe = { reason: 'batch', title, matched: prior.title };
          break;
        }
        let shared = 0;
        for (const token of tokens) if (prior.tokens.has(token)) shared += 1;
        const sim = shared / (tokens.size + prior.tokens.size - shared || 1);
        /* Same story, different wording: different outlets describe it with the
           same 4+ rare tokens, so a looser threshold is safe across sources. */
        const threshold = prior.source !== label ? 0.42 : 0.72;
        if (sim >= threshold && shared >= 4) {
          dupe = {
            reason: 'batch',
            title,
            matched: prior.title,
            similarity: Number(sim.toFixed(2)),
            crossSource: prior.source !== label
          };
          break;
        }
      }
    }
    if (!dupe) {
      for (const prior of historyTokens) {
        let shared = 0;
        for (const token of tokens) if (prior.tokens.has(token)) shared += 1;
        const sim = shared / (tokens.size + prior.tokens.size - shared || 1);
        if (sim >= 0.42 && shared >= 4) {
          dupe = { reason: 'history', title, matched: prior.title, similarity: Number(sim.toFixed(2)) };
          break;
        }
      }
    }

    if (dupe) {
      if (dupe.reason === 'history') dropped.duplicateInHistory.push(dupe);
      else dropped.duplicateInBatch.push(dupe);
      continue;
    }

    seenUrls.add(urlKey);
    seenKeys.push({ key, tokens, title, source: label });
    perSource.set(label, (perSource.get(label) || 0) + 1);
    kept.push({
      title: truncate(title, 220, ''),
      summary: truncate(item.summary || '', 400),
      image: item.image || '',
      url: item.url,
      source: item.source,
      sourceName: label,
      published: item.published || '',
      date: isoLocal(itemDate(item) || new Date()),
      extractedFrom: item.extractedFrom
    });
  }

  /* Recency: keep the freshest slice when the listing mixes in old sidebar items. */
  let fresh = kept;
  let staleDropped = 0;
  if (MAX_AGE_DAYS > 0) {
    const cutoff = Date.now() - MAX_AGE_DAYS * 86400000;
    const recent = kept.filter((item) => {
      const d = itemDate(item);
      return !d || d.getTime() >= cutoff;
    });
    if (recent.length >= Math.min(8, kept.length)) {
      staleDropped = kept.length - recent.length;
      fresh = recent;
    }
  }

  const finalItems = fresh.slice(0, MAX_TOTAL);
  /* Also remember the alternates we suppressed, so the same story filed by a
     different outlet does not resurface on the next run. */
  const suppressed = dropped.duplicateInBatch
    .filter((entry) => entry.reason !== 'url')
    .map((entry) => ({ title: entry.title, url: '', sourceName: 'dedupe' }));
  saveHistory(history, [...finalItems, ...suppressed]);

  const payload = {
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - started,
    requested: URLs,
    count: finalItems.length,
    sources: result.sources,
    warnings: result.warnings,
    browserFallbacks: browserUsed,
    dedupe: {
      batchDuplicates: dropped.duplicateInBatch.length,
      historyDuplicates: dropped.duplicateInHistory.length,
      staleDropped,
      batchDetail: dropped.duplicateInBatch,
      historyDetail: dropped.duplicateInHistory
    },
    items: finalItems
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2), 'utf8');

  if (browserFetcher) await browserFetcher.closeBrowser().catch(() => {});

  if (JSON_ONLY) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const bySource = new Map();
  for (const item of finalItems) {
    const k = item.sourceName || item.source || 'unknown';
    bySource.set(k, (bySource.get(k) || 0) + 1);
  }

  console.log(`\n=== ${finalItems.length} unique items in ${payload.elapsedMs} ms ===`);
  console.log('Per source:');
  for (const [name, n] of bySource) console.log(`  ${name.padEnd(24)} ${n}`);
  console.log(`Dropped: ${dropped.duplicateInBatch.length} in-batch dupes, ` +
    `${dropped.duplicateInHistory.length} already seen, ${staleDropped} stale`);
  if (browserUsed) console.log(`Browser fallbacks used: ${browserUsed}`);
  if (result.warnings.length) console.log('Warnings:', result.warnings.join(' | '));
  console.log('');

  finalItems.forEach((item, index) => {
    console.log(`${String(index + 1).padStart(2)}. [${item.sourceName}] ${item.date}`);
    console.log(`    ${item.title}`);
    console.log(`    ${item.url}`);
    if (item.summary) console.log(`    ${item.summary.slice(0, 170)}${item.summary.length > 170 ? '…' : ''}`);
    console.log('');
  });
  console.log(`JSON saved: ${OUT_PATH}`);
})().catch((error) => {
  console.error('Extraction failed:', error.message);
  process.exit(1);
});
