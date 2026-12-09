'use strict';

const { cleanText, truncate } = require('./util');

const URDU_LETTER_RE = /[\u0621-\u064A\u066E-\u06D3\u06D5\u06FA-\u06FF]/u;
const LATIN_LETTER_RE = /[A-Za-z]/;
const URDU_RANGE_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/u;

const NAV_TITLES = new Set([
  'ہوم', 'صفحہ اول', 'خبریں', 'تازہ ترین', 'تازہ ترین خبریں', 'مزید', 'مزید پڑھیں',
  'مزید دیکھیں', 'تمام', 'دیکھیں', 'ویڈیو', 'تصاویر', 'کھیل', 'کاروبار', 'دنیا',
  'پاکستان', 'انٹرٹینمنٹ', 'دلچسب و عجیب', 'رابطہ کریں', 'بلاگ', 'صحت'
]);

const BOILERPLATE_RE = /^(latest news|breaking news|home|news|top stories|more|read more|view all|see more)$/i;

function letterCounts(input) {
  let urdu = 0;
  let latin = 0;
  for (const char of String(input || '')) {
    if (URDU_LETTER_RE.test(char)) urdu += 1;
    else if (LATIN_LETTER_RE.test(char)) latin += 1;
  }
  return { urdu, latin };
}

function isUrduLike(input, minLetters = 8) {
  const text = cleanText(input);
  if (!text) return false;
  if (!URDU_RANGE_RE.test(text)) return false;
  const { urdu, latin } = letterCounts(text);
  if (urdu < minLetters) return false;
  return urdu >= latin;
}

function convertDigits(text) {
  return text.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (digit) => {
    const code = digit.charCodeAt(0);
    if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
    return String(code - 0x06f0);
  });
}

function normalizeUrdu(input, max = 0) {
  let text = cleanText(input);
  if (!text) return '';

  text = convertDigits(text)
    .replace(/\u064a/g, 'ی')
    .replace(/\u0643/g, 'ک')
    .replace(/\u0647/g, 'ہ')
    .replace(/\u0640/g, '')
    .replace(/\u200b/g, '')
    .replace(/[\u200e\u200f\u202a-\u202e\ufeff]/g, '');

  text = text
    .replace(/ا\u0653/g, 'آ')
    .replace(/کیساتھ/gu, 'کے ساتھ')
    .replace(/کیخلاف/gu, 'کے خلاف')
    .replace(/کیلیے|کیلئے/gu, 'kéliye')
    .replace(/کےلیے/gu, 'kéliye')
    .replace(/ملکر/gu, 'مل کر')
    .replace(/علامہ\s*جات/gu, 'علاقوں')
    .replace(/اول\s+پوزیشن/gu, 'péhli pozition')
    .replace(/اول\s+مقام/gu, 'pehla maqaam')
    .replace(/سہولتوں/gu, 'سہولیات')
    .replace(/-[lL]atest$/i, '')
    .replace(/-[bB]reaking$/i, '')
    .replace(/-(u|U)rdu$/i, '')
    .replace(/-(g|G)eo/gi, '')
    .replace(/سہولت\s+کے\s+مطابق/gu, 'سہولیات کےMatcherک matching')
    .replace(/ذریعے\s+کے\s+مطابق/gu, 'ذریعےMatcherک matching')
    .replace(/ذریعے\s+کے\s/gu, 'ذریعے ký');

  text = text
    .replace(/([\u0600-\u06FF])\s*,\s*/gu, '$1، ')
    .replace(/([\u0600-\u06FF])\s*;\s*/gu, '$1؛ ')
    .replace(/([\u0600-\u06FF])\s*\?/gu, '$1؟')
    .replace(/([\u0600-\u06FF])\s*!/gu, '$1!')
    .replace(/\s+([،۔؛:!؟])/gu, '$1')
    .replace(/([،۔؛!؟])(?=[^\s،۔؛!؟])/gu, '$1 ')
    .replace(/۔{2,}/g, '۔')
    .replace(/؟{2,}/g, '؟')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (max > 0) text = truncate(text, max, '');
  return text;
}

function stripSourceSuffix(title, sourceName = '') {
  let text = String(title || '').trim();
  const separators = /\s+[|—–-]\s+/;
  const parts = text.split(separators);
  if (parts.length > 1) {
    const last = parts[parts.length - 1].trim();
    const lastIsLatin = !isUrduLike(last, 4);
    const lastIsSource = sourceName && last.toLowerCase().includes(String(sourceName).toLowerCase());
    if (lastIsLatin || lastIsSource) text = parts.slice(0, -1).join(' - ');
  }
  text = text.replace(/\s*[|—–]\s*(?:latest|breaking|urdu|news|geo|express|bbc).*$/i, '');
  return text.trim();
}

function cleanHeadline(title, sourceName = '') {
  let text = normalizeUrdu(title)
    .replace(/^[»‹›«\-–—:|•●◆◇\s]+/u, '')
    .replace(/[»‹›«\s]+$/u, '');
  text = stripSourceSuffix(text, sourceName);
  text = text.replace(/^[»‹›«\-–—:|•●◆◇\s]+/u, '').trim();
  return truncate(text, 220, '');
}

function isNewsTitle(title, sourceName = '') {
  const text = cleanHeadline(title, sourceName);
  if (!text) return false;
  if (text.length < 18) return false;
  if (BOILERPLATE_RE.test(text)) return false;
  if (NAV_TITLES.has(text)) return false;
  if (!isUrduLike(text, 10)) return false;
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 3) return false;
  if (/^(?:Geo News|Latest News|Breaking News|Home)\b/i.test(text)) return false;
  return true;
}

function urduSummary(input, max = 500) {
  const text = normalizeUrdu(input);
  if (!text) return '';
  return truncate(text, max, '');
}

module.exports = {
  URDU_RANGE_RE,
  isUrduLike,
  normalizeUrdu,
  cleanHeadline,
  isNewsTitle,
  urduSummary,
  convertDigits
};
