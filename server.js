'use strict';

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const { extractFromUrls, fetchHtml } = require('./lib/extract');
const { renderBulletin, buildPreview, exportHtmlPages, closeBrowser } = require('./lib/bulletin');
const { attachImageData, fetchBestImageBuffer } = require('./lib/images');
const { buildMessages } = require('./lib/message');
const { formatUrduDate, todayUrdu } = require('./lib/util');
const { sampleItems } = require('./lib/sample');
const wa = require('./lib/whatsapp');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const OUTPUT_DIR = path.join(ROOT, 'output');
const SESSION_DIR = path.join(ROOT, 'sessions');

fs.mkdirSync(OUTPUT_DIR, { recursive: true });
fs.mkdirSync(SESSION_DIR, { recursive: true });

/* WhatsApp state lives in lib/whatsapp.js; this is only the env default. */
const defaultChannelId = process.env.WHATSAPP_CHANNEL_ID || '';

app.disable('x-powered-by');
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(ROOT, 'public'), {
  maxAge: '1h',
  setHeaders: (res, filePath) => {
    /* index.html must never be cached, otherwise UI fixes need a hard reload. */
    if (/\.html?$/i.test(filePath)) res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  }
}));
app.use('/output', express.static(OUTPUT_DIR, { maxAge: '1d' }));

function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function normalizeOptions(options = {}) {
  return {
    date: formatUrduDate(options.date || todayUrdu()),
    issue: options.issue || '1847',
    year: options.year || '12',
    brandUrdu: options.brandUrdu || 'مثبت میڈیا نیوز',
    brandEnglish: options.brandEnglish || 'MASBAT MEDIA NEWS',
    facebook: options.facebook || 'facebook.com/Masbatmedia',
    tagline: options.tagline || 'خبریں وہ، جو آپ تک پہنچیں!',
    leadId: options.leadId || ''
  };
}

function requestBaseUrl(req) {
  const host = req.get('host') || `localhost:${PORT}`;
  return `${req.protocol || 'http'}://${host}`;
}

/* ------------------------------------------------------------------ */
/*  Extraction                                                         */
/* ------------------------------------------------------------------ */

/* Sites behind a JS "checking your browser" interstitial (nawaiwaqt.com.pk)
   answer plain fetches with 503; retry those through Chromium. */
let browserFetch = null;
async function extractionFetcher(target, timeout) {
  try {
    return await fetchHtml(target, timeout);
  } catch (error) {
    if (!/HTTP (403|429|503)/.test(error.message)) throw error;
    if (!browserFetch) browserFetch = require('./lib/browser-fetch');
    return browserFetch.browserFetchHtml(target, Math.max(timeout || 15000, 45000));
  }
}

app.post('/api/extract', asyncRoute(async (req, res) => {
  const { urls, maxItems } = req.body || {};
  const list = Array.isArray(urls)
    ? urls
    : String(urls || '').split(/\s*[\n,]\s*/);
  const cleaned = list.map((u) => String(u || '').trim()).filter(Boolean);
  if (!cleaned.length) throw badRequest('Please provide at least one news page URL.');
  if (cleaned.length > 12) throw badRequest('Please provide 12 URLs or fewer at a time.');

  const result = await extractFromUrls(cleaned, {
    maxItems: maxItems || 24,
    fetcher: extractionFetcher
  });
  res.json(result);
}));

/* ------------------------------------------------------------------ */
/*  Image proxy (thumbnails in the editor)                             */
/* ------------------------------------------------------------------ */

app.get('/api/img', asyncRoute(async (req, res) => {
  const url = String(req.query.u || '');
  const referer = String(req.query.ref || '');
  if (!url) throw badRequest('Image URL is required.');
  const { buf, type } = await fetchBestImageBuffer(url, referer);
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.send(buf);
}));

/* ------------------------------------------------------------------ */
/*  Bulletin generation (server-rendered PNG)                          */
/* ------------------------------------------------------------------ */

app.post('/api/bulletin', asyncRoute(async (req, res) => {
  const { items, options } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    throw badRequest('At least one news item is required.');
  }
  if (items.length > 60) throw badRequest('A maximum of 60 news items is supported.');

  const opts = normalizeOptions(options);
  const withImages = await attachImageData(items);
  const rendered = await renderBulletin(withImages, opts);
  const messages = buildMessages(withImages, rendered.pages, opts);

  res.json({
    ok: true,
    pageCount: rendered.pageCount,
    pages: rendered.pages,
    messages,
    options: rendered.options
  });
}));

/* ------------------------------------------------------------------ */
/*  Editable bulletin preview + PNG export                             */
/* ------------------------------------------------------------------ */

app.post('/api/preview', asyncRoute(async (req, res) => {
  const { items, options } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    throw badRequest('At least one news item is required.');
  }
  if (items.length > 60) throw badRequest('A maximum of 60 news items is supported.');

  const opts = normalizeOptions(options);
  const withImages = await attachImageData(items);
  const baseUrl = requestBaseUrl(req);
  const preview = buildPreview(withImages, { ...opts, baseUrl });
  const messages = buildMessages(withImages, preview.pages, preview.options);

  res.json({
    ok: true,
    pageCount: preview.pageCount,
    pages: preview.pages,
    messages,
    options: preview.options,
    baseUrl
  });
}));

app.post('/api/export', asyncRoute(async (req, res) => {
  const { pages } = req.body || {};
  if (!Array.isArray(pages) || pages.length === 0) {
    throw badRequest('At least one edited page is required.');
  }
  if (pages.length > 6) throw badRequest('A maximum of 6 pages can be exported at once.');

  const sanitized = pages.map((page, index) => {
    let html = String((page && page.html) || '');
    if (!html || html.length < 100) throw badRequest(`Page ${index + 1} is empty.`);
    if (html.length > 22_000_000) throw badRequest(`Page ${index + 1} is too large.`);
    html = html
      .replace(/<style id="__editor_style">[\s\S]*?<\/style>/gi, '')
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/\scontenteditable="[^"]*"/gi, '')
      .replace(/\sspellcheck="[^"]*"/gi, '')
      .replace(/\sdata-editor-[a-z-]+="[^"]*"/gi, '')
      .replace(/__selected-(?:image|text)/g, '');
    return { html, page: index + 1 };
  });

  const result = await exportHtmlPages(sanitized, { baseUrl: requestBaseUrl(req) });
  res.json({ ok: true, ...result });
}));

/* ------------------------------------------------------------------ */
/*  Sample bulletin                                                    */
/* ------------------------------------------------------------------ */

app.get('/api/sample', (req, res) => {
  res.json({
    items: sampleItems(),
    options: {
      date: todayUrdu(),
      issue: '1847',
      year: '12',
      facebook: 'facebook.com/Masbatmedia',
      tagline: 'خبریں وہ، جو آپ تک پہنچیں!'
    }
  });
});

/* ------------------------------------------------------------------ */
/*  Health                                                             */
/* ------------------------------------------------------------------ */

app.get('/api/health', (req, res) => {
  const snap = wa.snapshot();
  res.json({
    ok: true,
    node: process.version,
    uptime: Math.round(process.uptime()),
    whatsappReady: snap.ready,
    whatsappStatus: snap.status,
    date: todayUrdu()
  });
});

/* ------------------------------------------------------------------ */
/*  WhatsApp posting                                                   */
/* ------------------------------------------------------------------ */

app.get('/whatsapp/status', (req, res) => {
  res.json({ ...wa.snapshot(), channelId: wa.state.channelId || defaultChannelId });
});

app.post('/whatsapp/connect', asyncRoute(async (req, res) => {
  const body = req.body || {};
  if (body.channelId) wa.state.channelId = String(body.channelId).trim();
  await wa.start().catch(() => {});
  res.json(wa.snapshot());
}));

app.get('/whatsapp/qr', asyncRoute(async (req, res) => {
  await wa.start().catch(() => {});
  res.json({
    ...wa.snapshot(),
    message: wa.state.status === 'ready'
      ? 'WhatsApp is already connected.'
      : 'Scan the QR code shown in the connection panel.'
  });
}));

app.get('/whatsapp/qr.png', asyncRoute(async (req, res) => {
  const snap = wa.snapshot();
  if (!snap.qr) throw badRequest('No QR code is available yet.');
  const base64 = snap.qr.split(',')[1] || '';
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'no-store');
  res.send(Buffer.from(base64, 'base64'));
}));

app.get('/whatsapp/chats', asyncRoute(async (req, res) => {
  const chats = await wa.listChats({ query: String(req.query.q || ''), limit: 60 });
  res.json({ ready: wa.state.status === 'ready', chats });
}));

app.post('/whatsapp/logout', asyncRoute(async (req, res) => {
  const reset = Boolean((req.body || {}).reset);
  const snap = await wa.stop({ logout: true, reset });
  res.json({ ok: true, ...snap });
}));

app.post('/api/whatsapp/post', asyncRoute(async (req, res) => {
  const { message, image, channelId } = req.body || {};
  const target = channelId || wa.state.channelId || defaultChannelId;
  if (!target) throw badRequest('WhatsApp channel/chat ID is required.');
  if (!message && !image) throw badRequest('A message or image is required.');
  if (channelId) wa.state.channelId = String(channelId).trim();

  const result = await wa.send({ message, image, channelId: target }, { fetchImageBuffer: fetchBestImageBuffer });
  res.json({ ok: true, sentTo: result.chatId, messageId: result.id });
}));

/* ------------------------------------------------------------------ */
/*  Publishing pipeline (auto-post to the WhatsApp channel)            */
/* ------------------------------------------------------------------ */

const publisher = require('./lib/publisher');

app.get('/api/publish/state', (req, res) => {
  res.json({
    current: publisher.currentRun(),
    history: publisher.lastRuns(10),
    whatsapp: { status: wa.state.status, ready: wa.state.ready },
    channelId: wa.state.channelId || defaultChannelId
  });
});

app.post('/api/publish', asyncRoute(async (req, res) => {
  const { pages, channelId, mode } = req.body || {};
  if (!Array.isArray(pages) || !pages.length) throw badRequest('At least one rendered page is required.');
  if (pages.length > 6) throw badRequest('A maximum of 6 pages can be published at once.');
  if (!wa.state.ready) {
    const error = new Error('WhatsApp is not connected. Open the connection panel and scan the QR code.');
    error.status = 503;
    throw error;
  }
  const result = await publisher.publishPages({
    pages: pages.map((page, index) => ({
      page: Number(page.page) || index + 1,
      image: String(page.image || ''),
      caption: String(page.caption || '')
    })),
    channelId,
    mode: mode === 'text' ? 'text' : 'image'
  });
  res.json({ ok: result.failed === 0, ...result });
}));

app.post('/api/publish/auto', asyncRoute(async (req, res) => {
  const { urls, maxItems, options, channelId, mode } = req.body || {};
  if (!wa.state.ready) {
    const error = new Error('WhatsApp is not connected. Open the connection panel and scan the QR code.');
    error.status = 503;
    throw error;
  }
  const result = await publisher.autoPublish({
    urls,
    maxItems: Math.max(2, Math.min(40, Number(maxItems) || 20)),
    options: options || {},
    channelId,
    mode: mode === 'text' ? 'text' : 'image'
  });
  res.json({ ok: result.failed === 0, ...result });
}));

/* Daily auto-publish: enable with AUTO_PUBLISH_AT=07:30 and AUTO_PUBLISH_URLS=... */
function startAutoSchedule() {
  const at = String(process.env.AUTO_PUBLISH_AT || '').trim();
  const urls = String(process.env.AUTO_PUBLISH_URLS || '').trim();
  if (!at || !urls) return;
  const [hour, minute] = at.split(':').map((n) => Number(n));
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
    console.error('[auto-publish] AUTO_PUBLISH_AT must look like 07:30');
    return;
  }
  let lastDay = '';
  console.log(`[auto-publish] scheduled daily at ${at}`);
  setInterval(() => {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    if (now.getHours() !== hour || now.getMinutes() !== minute || lastDay === day) return;
    lastDay = day;
    if (!wa.state.ready) {
      console.error('[auto-publish] skipped — WhatsApp is not connected');
      return;
    }
    publisher.autoPublish({
      urls: urls.split(',').map((u) => u.trim()).filter(Boolean),
      maxItems: Number(process.env.AUTO_PUBLISH_MAX) || 20,
      options: {},
      mode: process.env.AUTO_PUBLISH_MODE === 'text' ? 'text' : 'image'
    })
      .then((result) => console.log(`[auto-publish] ${result.sent}/${result.total} pages sent`))
      .catch((error) => console.error('[auto-publish] failed:', error.message));
  }, 30000).unref();
}

/* ------------------------------------------------------------------ */
/*  Errors & startup                                                   */
/* ------------------------------------------------------------------ */

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error('[error]', err && err.stack ? err.stack : err);
  const status = err.status || (err.name === 'TimeoutError' ? 504 : 500);
  res.status(status).json({
    error: err.message || 'Something went wrong.',
    ...(err.status === 400 ? { hint: 'Check the URL or the edited content and try again.' } : {})
  });
});

const server = app.listen(PORT, () => {
  console.log('\nمثبت میڈیا — بلیٹن اسٹوڈیو');
  console.log(`Musbat Media platform: http://localhost:${PORT}`);
  console.log(`Today (Urdu): ${todayUrdu()}\n`);
  startAutoSchedule();
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Set PORT=3001 in .env or stop the other process.`);
    process.exit(1);
  }
  throw error;
});

async function shutdown(signal) {
  console.log(`\n${signal} received. Shutting down...`);
  server.close();
  await closeBrowser();
  await wa.stop({ logout: false }).catch(() => {});
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
