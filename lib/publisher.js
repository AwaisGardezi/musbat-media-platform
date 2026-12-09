'use strict';

/**
 * Publish pipeline: bulletin pages (or plain news text) → WhatsApp channel.
 *
 * Two entry points:
 *   publishPages()  — send already-rendered pages with their captions
 *   autoPublish()   — extract → render → send in one call
 *
 * Both write a run log to output/publish-log.json so the UI can show history.
 */

const fs = require('fs');
const path = require('path');

const wa = require('./whatsapp');
const { extractFromUrls, fetchHtml } = require('./extract');
const { renderBulletin, closeBrowser } = require('./bulletin');
const { attachImageData, fetchBestImageBuffer } = require('./images');
const { buildMessages } = require('./message');
const { formatUrduDate } = require('./util');

const ROOT = path.join(__dirname, '..');
const LOG_PATH = path.join(ROOT, 'output/publish-log.json');
const SEND_GAP_MS = Number(process.env.WA_SEND_GAP_MS) || 1500;

const run = {
  id: '',
  startedAt: '',
  finishedAt: '',
  mode: '',
  channelId: '',
  status: 'idle',
  total: 0,
  sent: 0,
  failed: 0,
  pages: [],
  error: ''
};

function newRunId() {
  return new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
}

function persist(summary) {
  try {
    let log = [];
    if (fs.existsSync(LOG_PATH)) {
      log = JSON.parse(fs.readFileSync(LOG_PATH, 'utf8'));
      if (!Array.isArray(log)) log = [];
    }
    log.unshift(summary);
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    fs.writeFileSync(LOG_PATH, JSON.stringify(log.slice(0, 30), null, 2), 'utf8');
  } catch { /* logging must never break publishing */ }
}

function lastRuns(limit = 10) {
  try {
    const log = JSON.parse(fs.readFileSync(LOG_PATH, 'utf8'));
    return Array.isArray(log) ? log.slice(0, limit) : [];
  } catch {
    return [];
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ------------------------------------------------------------------ */
/*  Page publishing                                                    */
/* ------------------------------------------------------------------ */

/**
 * @param {object} input
 * @param {Array<{image:string, page?:number, caption?:string}>} input.pages
 * @param {string} input.channelId
 * @param {'image'|'text'} input.mode  image = picture + caption, text = caption only
 * @param {(p:object)=>void} [input.onProgress]
 */
async function publishPages({ pages = [], channelId = '', mode = 'image', onProgress } = {}) {
  if (!Array.isArray(pages) || !pages.length) {
    throw Object.assign(new Error('No pages to publish.'), { status: 400 });
  }
  const target = channelId || wa.state.channelId;
  if (!target) throw Object.assign(new Error('Select a WhatsApp channel first.'), { status: 400 });

  run.id = newRunId();
  run.startedAt = new Date().toISOString();
  run.finishedAt = '';
  run.mode = mode;
  run.channelId = target;
  run.status = 'running';
  run.total = pages.length;
  run.sent = 0;
  run.failed = 0;
  run.pages = [];
  run.error = '';

  for (const page of pages) {
    const index = page.page || run.pages.length + 1;
    const entry = { page: index, image: page.image || '', status: 'pending', error: '', messageId: null };
    run.pages.push(entry);
    if (onProgress) onProgress({ ...run, pages: [...run.pages] });

    try {
      const result = await wa.send({
        message: page.caption || '',
        image: mode === 'image' ? page.image : '',
        channelId: target
      }, { fetchImageBuffer: fetchBestImageBuffer });
      entry.status = 'sent';
      entry.messageId = result.id;
      run.sent += 1;
    } catch (error) {
      entry.status = 'failed';
      entry.error = error.message;
      run.failed += 1;
    }
    if (onProgress) onProgress({ ...run, pages: [...run.pages] });
    if (pages.indexOf(page) < pages.length - 1) await sleep(SEND_GAP_MS);
  }

  run.finishedAt = new Date().toISOString();
  run.status = run.failed === 0 ? 'done' : (run.sent ? 'partial' : 'failed');
  persist({ ...run, pages: run.pages });
  return { ...run };
}

/* ------------------------------------------------------------------ */
/*  One-shot: news → bulletin → channel                                */
/* ------------------------------------------------------------------ */

async function extractionFetcher(target, timeout) {
  try {
    return await fetchHtml(target, timeout);
  } catch (error) {
    if (!/HTTP (403|429|503)/.test(error.message)) throw error;
    const browser = require('./browser-fetch');
    return browser.browserFetchHtml(target, Math.max(timeout || 15000, 45000));
  }
}

async function autoPublish({
  urls = [],
  maxItems = 20,
  options = {},
  channelId = '',
  mode = 'image',
  onProgress
} = {}) {
  const list = (Array.isArray(urls) ? urls : String(urls || '').split(/[\s,]+/))
    .map((u) => String(u || '').trim())
    .filter((u) => /^https?:\/\//i.test(u));
  if (!list.length) throw Object.assign(new Error('At least one news URL is required.'), { status: 400 });

  const target = channelId || wa.state.channelId;
  if (!target) throw Object.assign(new Error('Select a WhatsApp channel first.'), { status: 400 });

  if (onProgress) onProgress({ stage: 'extract', message: 'خبریں حاصل کی جا رہی ہیں…' });
  const extracted = await extractFromUrls(list, { maxItems, fetcher: extractionFetcher });
  if (!extracted.items.length) throw Object.assign(new Error('No news items were found.'), { status: 400 });

  if (onProgress) onProgress({ stage: 'render', message: 'بلیٹن تیار کیا جا رہا ہے…' });
  const withImages = await attachImageData(extracted.items);
  const opts = {
    date: options.date || formatUrduDate(new Date()),
    issue: options.issue || '1847',
    year: options.year || '12',
    brandUrdu: options.brandUrdu || 'مثبت میڈیا نیوز',
    brandEnglish: options.brandEnglish || 'MASBAT MEDIA NEWS',
    facebook: options.facebook || 'facebook.com/Masbatmedia',
    tagline: options.tagline || 'خبریں وہ، جو آپ تک پہنچیں!',
    leadId: options.leadId || ''
  };
  const rendered = await renderBulletin(withImages, opts);
  const messages = buildMessages(withImages, rendered.pages, rendered.options);

  const pages = rendered.pages.map((page, index) => ({
    page: page.page,
    image: page.image,
    caption: messages.captions[index] ? messages.captions[index].message : ''
  }));

  if (onProgress) onProgress({ stage: 'send', message: 'واٹس ایپ چینل پر بھیجا جا رہا ہے…', pages });
  const result = await publishPages({ pages, channelId: target, mode, onProgress });

  await closeBrowser().catch(() => {});
  return {
    ...result,
    extracted: extracted.count,
    pageCount: rendered.pageCount,
    sources: extracted.sources,
    warnings: extracted.warnings
  };
}

function currentRun() {
  return { ...run, pages: [...run.pages] };
}

module.exports = { publishPages, autoPublish, currentRun, lastRuns };
