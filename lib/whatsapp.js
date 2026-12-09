'use strict';

/**
 * WhatsApp connection manager — one long-lived client, an explicit state
 * machine, QR as a data URL for the UI, and a send pipeline that waits for
 * readiness instead of polling blindly.
 *
 * States: idle → starting → qr → authenticated → ready
 *         ready → disconnected → starting … (auto-reconnect with backoff)
 *         any → error (with hint), logout → idle
 */

const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');

const ROOT = path.join(__dirname, '..');
const SESSION_DIR = path.join(ROOT, 'sessions');
const CLIENT_ID = 'musbat';

const MAX_RECONNECTS = 3;
const BACKOFF_MS = [3000, 10000, 25000];
const READY_TIMEOUT_MS = 90000;

const state = {
  status: 'idle',
  qr: '',
  qrDataUrl: '',
  qrIssuedAt: 0,
  ready: false,
  me: null,
  channelId: process.env.WHATSAPP_CHANNEL_ID || '',
  lastError: '',
  hint: '',
  attempts: 0,
  reconnects: 0,
  startedAt: 0,
  readyAt: 0,
  log: []
};

let client = null;
let initPromise = null;
let readyWaiters = [];
let watchdog = null;
let reconnectTimer = null;
let stoppedByUser = false;

function log(message, level = 'info') {
  const entry = { at: new Date().toISOString(), level, message };
  state.log.push(entry);
  if (state.log.length > 60) state.log.shift();
  const line = `[wa:${level}] ${message}`;
  if (level === 'error') console.error(line);
  else console.log(line);
}

function snapshot() {
  return {
    status: state.status,
    ready: state.ready,
    qr: state.qrDataUrl,
    qrIssuedAt: state.qrIssuedAt,
    qrAgeMs: state.qrIssuedAt ? Date.now() - state.qrIssuedAt : 0,
    me: state.me,
    channelId: state.channelId,
    lastError: state.lastError,
    hint: state.hint,
    attempts: state.attempts,
    reconnects: state.reconnects,
    uptimeMs: state.readyAt ? Date.now() - state.readyAt : 0,
    log: state.log.slice(-12)
  };
}

function settleReadyWaiters(error) {
  const waiters = readyWaiters;
  readyWaiters = [];
  for (const waiter of waiters) {
    if (error) waiter.reject(error);
    else waiter.resolve(snapshot());
  }
}

function setStatus(status, extra = {}) {
  state.status = status;
  Object.assign(state, extra);
  state.ready = status === 'ready';
  if (status === 'ready') {
    state.readyAt = Date.now();
    state.lastError = '';
    state.hint = '';
    state.qr = '';
    state.qrDataUrl = '';
    settleReadyWaiters(null);
  }
}

function fail(message, hint = '') {
  setStatus('error', { lastError: message, hint });
  settleReadyWaiters(Object.assign(new Error(message), { status: 503, hint }));
}

function clearWatchdog() {
  if (watchdog) {
    clearTimeout(watchdog);
    watchdog = null;
  }
}

function armWatchdog() {
  clearWatchdog();
  watchdog = setTimeout(() => {
    /* Only a client that never produced a QR is genuinely stuck — once a QR is
       on screen the wait is on the human scanning it. */
    if (state.status !== 'starting') return;
    fail(
      'WhatsApp startup timed out.',
      'Puppeteer/Chromium may be blocked. Check the server log, then press "دوبارہ کوشش".'
    );
    log('startup watchdog fired', 'error');
  }, READY_TIMEOUT_MS);
}

function scheduleReconnect() {
  if (stoppedByUser) return;
  if (state.reconnects >= MAX_RECONNECTS) {
    fail('WhatsApp disconnected repeatedly.', 'Press "دوبارہ کوشش" or reset the session.');
    return;
  }
  const delay = BACKOFF_MS[Math.min(state.reconnects, BACKOFF_MS.length - 1)];
  state.reconnects += 1;
  log(`reconnect ${state.reconnects}/${MAX_RECONNECTS} in ${delay}ms`, 'warn');
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    client = null;
    initPromise = null;
    start().catch((error) => fail(error.message));
  }, delay);
}

async function onQr(qr) {
  state.qr = qr;
  state.qrIssuedAt = Date.now();
  setStatus('qr', { qrIssuedAt: state.qrIssuedAt });
  try {
    state.qrDataUrl = await QRCode.toDataURL(qr, {
      errorCorrectionLevel: 'M',
      margin: 1,
      width: 320,
      color: { dark: '#0b1b33', light: '#ffffff' }
    });
  } catch (error) {
    state.qrDataUrl = '';
    log(`QR render failed: ${error.message}`, 'error');
  }
  log('QR ready for scanning');
}

function buildClient() {
  const instance = new Client({
    authStrategy: new LocalAuth({ clientId: CLIENT_ID, dataPath: SESSION_DIR }),
    puppeteer: {
      headless: 'new',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--no-first-run'
      ]
    }
  });

  instance.on('qr', (qr) => { onQr(qr).catch(() => {}); });

  instance.on('loading_screen', (percent, message) => {
    log(`loading ${percent}% ${message || ''}`.trim());
  });

  instance.on('authenticated', () => {
    clearWatchdog();
    log('authenticated');
    setStatus('authenticated');
  });

  instance.on('auth_failure', (message) => {
    log(`auth failure: ${message}`, 'error');
    fail(`WhatsApp authentication failed: ${message}`, 'Reset the session and scan again.');
  });

  instance.on('ready', () => {
    clearWatchdog();
    state.reconnects = 0;
    const info = instance.info || {};
    const wid = info.wid && (info.wid._serialized || info.wid.user);
    state.me = {
      name: info.pushname || '',
      number: wid || '',
      platform: info.platform || ''
    };
    setStatus('ready');
    log(`ready as ${state.me.name || state.me.number || 'unknown'}`);
  });

  instance.on('disconnected', (reason) => {
    clearWatchdog();
    log(`disconnected: ${reason}`, 'warn');
    setStatus('disconnected', { lastError: `Disconnected: ${reason}` });
    client = null;
    initPromise = null;
    scheduleReconnect();
  });

  instance.on('change_state', (value) => log(`state ${value}`));

  return instance;
}

async function start() {
  if (state.status === 'ready') return snapshot();
  if (initPromise) return initPromise;

  stoppedByUser = false;
  state.attempts += 1;
  setStatus('starting', { hint: 'Chromium is starting and the WhatsApp session is loading.' });
  armWatchdog();
  log('starting client');

  initPromise = (async () => {
    client = buildClient();
    await client.initialize();
    return client;
  })()
    .catch((error) => {
      initPromise = null;
      client = null;
      fail(error.message || 'WhatsApp client failed to start.', 'Check that Chromium is available, then retry.');
      throw error;
    });

  return initPromise;
}

function waitForReady(timeoutMs = 60000) {
  if (state.status === 'ready') return Promise.resolve(snapshot());
  if (state.status === 'error') {
    return Promise.reject(Object.assign(new Error(state.lastError || 'WhatsApp error'), { status: 503 }));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      readyWaiters = readyWaiters.filter((w) => w.resolve !== wrapped);
      reject(Object.assign(new Error('WhatsApp is not ready yet. Open the connection panel and scan the QR code.'), { status: 503 }));
    }, timeoutMs);

    const wrapped = (value) => { clearTimeout(timer); resolve(value); };
    const wrappedReject = (error) => { clearTimeout(timer); reject(error); };
    readyWaiters.push({ resolve: wrapped, reject: wrappedReject });
  });
}

async function stop({ logout = false, reset = false } = {}) {
  stoppedByUser = true;
  clearWatchdog();
  clearTimeout(reconnectTimer);
  reconnectTimer = null;

  const instance = client;
  client = null;
  initPromise = null;

  if (instance) {
    try {
      if (logout) await instance.logout();
    } catch (error) {
      log(`logout failed: ${error.message}`, 'warn');
    }
    try { await instance.destroy(); } catch { /* ignore */ }
  }

  if (reset) {
    /* Never delete a session blindly: rename it so a wrong reset is reversible. */
    const dir = path.join(SESSION_DIR, `session-${CLIENT_ID}`);
    if (fs.existsSync(dir)) {
      const backup = `${dir}.bak-${Date.now()}`;
      try {
        fs.renameSync(dir, backup);
        log(`session moved to ${path.basename(backup)}`, 'warn');
      } catch (error) {
        log(`session reset failed: ${error.message}`, 'error');
      }
    }
  }

  setStatus('idle', { me: null, qrDataUrl: '', qr: '', lastError: '' });
  log(reset ? 'client stopped, session reset' : 'client stopped');
  return snapshot();
}

/* ------------------------------------------------------------------ */
/*  Sending                                                            */
/* ------------------------------------------------------------------ */

function normalizeTarget(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (/@(c\.us|g\.us|newsletter|broadcast)$/i.test(value)) return value;
  if (/^https?:\/\/(www\.)?chat\.whatsapp\.com\//i.test(value)) return value;
  const digits = value.replace(/[^\d]/g, '');
  if (digits.length >= 8) return `${digits}@c.us`;
  return value;
}

async function resolveChat(target) {
  const normalized = normalizeTarget(target);
  if (!normalized) throw Object.assign(new Error('Target chat is required.'), { status: 400 });

  if (/^https?:\/\/(www\.)?chat\.whatsapp\.com\//i.test(normalized)) {
    const code = normalized.split('/').pop().split('?')[0];
    const invite = await client.acceptInvite(code).catch(() => null);
    if (invite) return invite;
    throw Object.assign(new Error('Invite link could not be accepted.'), { status: 400 });
  }

  try {
    const chat = await client.getChatById(normalized);
    if (chat) return chat;
  } catch { /* fall through to serialized id */ }

  return normalized;
}

async function listChats({ query = '', limit = 40 } = {}) {
  if (state.status !== 'ready' || !client) return [];
  const chats = await client.getChats();
  const needle = String(query || '').trim().toLowerCase();
  return chats
    .filter((chat) => chat && chat.id)
    .filter((chat) => chat.isChannel || chat.isGroup || chat.id.server === 'newsletter' || chat.id.server === 'g.us')
    .filter((chat) => {
      if (!needle) return true;
      const name = (chat.name || '').toLowerCase();
      const id = String(chat.id._serialized || '').toLowerCase();
      return name.includes(needle) || id.includes(needle);
    })
    .slice(0, limit)
    .map((chat) => ({
      id: chat.id._serialized,
      name: chat.name || '',
      isChannel: Boolean(chat.isChannel || chat.id.server === 'newsletter'),
      isGroup: Boolean(chat.isGroup),
      participants: chat.groupMetadata ? chat.groupMetadata.participants.length : undefined
    }));
}

async function resolveImage(image, fetchImageBuffer) {
  if (!image) return null;
  if (/^data:image\//i.test(image)) {
    const match = image.match(/^data:([^;]+);base64,(.+)$/s);
    if (!match) return null;
    return new MessageMedia(match[1], match[2], 'bulletin.png');
  }
  if (/^https?:\/\//i.test(image)) {
    const { buf, type } = await fetchImageBuffer(image, '');
    return new MessageMedia(type, buf.toString('base64'), 'bulletin.png');
  }
  let filePath = image;
  if (image.startsWith('/output/')) filePath = path.join(ROOT, 'output', image.replace('/output/', ''));
  else if (!path.isAbsolute(image)) filePath = path.join(ROOT, image);
  if (!fs.existsSync(filePath)) return null;
  const ext = path.extname(filePath).toLowerCase();
  const type = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[ext] || 'image/png';
  return new MessageMedia(type, fs.readFileSync(filePath).toString('base64'), path.basename(filePath));
}

async function send({ message = '', image = '', channelId = '' }, deps = {}) {
  const target = channelId || state.channelId;
  if (!target) throw Object.assign(new Error('WhatsApp channel/chat is not selected.'), { status: 400 });
  if (!message && !image) throw Object.assign(new Error('A message or an image is required.'), { status: 400 });

  if (state.status !== 'ready') {
    await start().catch(() => {});
    await waitForReady(45000);
  }
  if (state.status !== 'ready' || !client) {
    throw Object.assign(new Error('WhatsApp is not connected.'), { status: 503 });
  }

  const chatId = await resolveChat(target);
  const media = await resolveImage(image, deps.fetchImageBuffer);

  const attempt = async () => {
    if (media) return client.sendMessage(chatId, media, { caption: message || '' });
    return client.sendMessage(chatId, message);
  };

  try {
    const sent = await attempt();
    log(`sent to ${typeof chatId === 'string' ? chatId : chatId.id._serialized}`);
    return { chatId: typeof chatId === 'string' ? chatId : chatId.id._serialized, id: sent && sent.id ? sent.id.id : null };
  } catch (error) {
    log(`send failed (${error.message}), retrying once`, 'warn');
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const sent = await attempt();
    log('sent on retry');
    return { chatId: typeof chatId === 'string' ? chatId : chatId.id._serialized, id: sent && sent.id ? sent.id.id : null };
  }
}

module.exports = {
  snapshot,
  start,
  stop,
  send,
  waitForReady,
  listChats,
  resolveChat,
  normalizeTarget,
  resolveImage,
  state
};
