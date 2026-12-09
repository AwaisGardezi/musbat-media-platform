'use strict';

const crypto = require('crypto');

const URDU_MONTHS = [
  'جنوری', 'فروری', 'مارچ', 'اپریل', 'مئی', 'جون',
  'جولائی', 'اگست', 'ستمبر', 'اکتوبر', 'نومبر', 'دسمبر'
];

const URDU_MONTH_RE = new RegExp(`(${URDU_MONTHS.join('|')})`);

function cleanText(input) {
  return String(input == null ? '' : input)
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b\u200e\u200f\u202a-\u202e\ufeff]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function escapeHtml(input) {
  return String(input == null ? '' : input).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function truncate(input, max, suffix = '…') {
  const text = cleanText(input);
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const cut = chars.slice(0, max);
  const joined = cut.join('');
  const at = joined.lastIndexOf(' ');
  const base = at > max * 0.6 ? joined.slice(0, at) : joined;
  return base.replace(/[\s,،;؛:۔.!?؟\-–—]+$/u, '') + suffix;
}

function firstSentence(text, max = 220) {
  const t = cleanText(text);
  if (!t) return '';
  const m = t.match(/^(.{20,}?[۔.!?؟])(?:\s|$)/u);
  return truncate(m ? m[1] : t, max);
}

function splitSentences(text) {
  return cleanText(text)
    .split(/(?<=[۔.!?؟])\s+/u)
    .map((s) => cleanText(s))
    .filter(Boolean);
}

function normalizeUrl(input, base) {
  try {
    const u = new URL(input, base);
    if (!/^https?:$/.test(u.protocol)) return '';
    u.hash = '';
    const drop = [];
    u.searchParams.forEach((_, key) => {
      if (/^(utm_|fbclid|gclid|yclid|mc_|ref|ref_src|source|share|s=|amp;)/i.test(key)) drop.push(key);
    });
    drop.forEach((k) => u.searchParams.delete(k));
    if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
    return u.toString();
  } catch {
    return '';
  }
}

function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h === '0.0.0.0') return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true;
  return false;
}

function formatUrduDate(input, timeZone = 'Asia/Karachi') {
  if (input && URDU_MONTH_RE.test(String(input)) && /\d{4}/.test(String(input))) {
    return cleanText(input);
  }
  let date = input ? new Date(input) : new Date();
  if (Number.isNaN(date.getTime())) date = new Date();
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone, day: 'numeric', month: 'numeric', year: 'numeric'
    }).formatToParts(date);
  } catch {
    parts = new Intl.DateTimeFormat('en-US', {
      day: 'numeric', month: 'numeric', year: 'numeric'
    }).formatToParts(date);
  }
  const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
  const day = get('day');
  const month = Number(get('month'));
  const year = get('year');
  return `${day} ${URDU_MONTHS[Math.max(0, Math.min(11, month - 1))]} ${year}`;
}

function todayUrdu(timeZone = 'Asia/Karachi') {
  return formatUrduDate(new Date(), timeZone);
}

function sha1(value) {
  return crypto.createHash('sha1').update(String(value)).digest('hex');
}

function compactLines(lines) {
  const out = [];
  for (const line of lines) {
    const value = line == null ? '' : String(line);
    if (value.trim() === '' && (out.length === 0 || out[out.length - 1].trim() === '')) continue;
    out.push(value);
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  return out.join('\n');
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const i = index++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

module.exports = {
  URDU_MONTHS,
  cleanText,
  escapeHtml,
  truncate,
  firstSentence,
  splitSentences,
  normalizeUrl,
  isPrivateHost,
  formatUrduDate,
  todayUrdu,
  sha1,
  compactLines,
  mapLimit
};
