'use strict';

/**
 * Headless-browser fetch fallback for news sites that answer plain HTTP
 * requests with a JS "checking your browser" interstitial (HTTP 503/403).
 *
 * A single Chromium instance + a single browser context is reused so that the
 * challenge cookie earned on the first page load covers every later request to
 * the same host.
 */

const puppeteer = require('puppeteer');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const CHALLENGE_RE = /checking your browser|cf-browser-verification|just a moment|ddos protection|enable javascript and cookies/i;

let browserPromise = null;
let browserInstance = null;

async function getBrowser() {
  if (browserInstance && browserInstance.connected) return browserInstance;
  if (!browserPromise) {
    browserPromise = puppeteer
      .launch({
        headless: 'new',
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-blink-features=AutomationControlled',
          '--lang=ur-PK,ur'
        ]
      })
      .then((browser) => {
        browserInstance = browser;
        browser.on('disconnected', () => {
          browserInstance = null;
          browserPromise = null;
        });
        return browser;
      })
      .catch((error) => {
        browserPromise = null;
        throw error;
      });
  }
  return browserPromise;
}

async function openPage() {
  const browser = await getBrowser();
  const context = browser.defaultBrowserContext();
  await context.overridePermissions('about:blank', []).catch(() => {});
  const page = await browser.newPage();
  await page.setUserAgent(UA);
  await page.setExtraHTTPHeaders({ 'Accept-Language': 'ur-PK,ur;q=0.9,en-US;q=0.7,en;q=0.6' });
  await page.setViewport({ width: 1366, height: 900 });
  page.setDefaultNavigationTimeout(45000);
  return page;
}

function isChallenge(html) {
  return CHALLENGE_RE.test(html.slice(0, 4000));
}

/**
 * Load a URL through Chromium, waiting out the interstitial when present.
 * @returns {Promise<{html: string, finalUrl: string, contentType: string}>}
 */
async function browserFetchHtml(url, timeout = 45000) {
  if (!/^https?:/i.test(String(url || ''))) throw new Error('Only http:// and https:// URLs are supported.');
  const page = await openPage();
  try {
    let response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
    let html = await page.content();

    if (!response || response.status() >= 400 || isChallenge(html)) {
      // The interstitial sets its cookie client-side; give it a moment, then reload.
      await new Promise((resolve) => setTimeout(resolve, 3500));
      response = await page.reload({ waitUntil: 'networkidle2', timeout }).catch(() => response);
      html = await page.content();
    }

    if (!html || html.length < 200) throw new Error('Browser returned an empty page.');
    if (isChallenge(html)) throw new Error('Browser challenge could not be cleared.');

    const finalUrl = page.url() || url;
    return { html, finalUrl, contentType: 'text/html; charset=utf-8' };
  } finally {
    await page.close().catch(() => {});
  }
}

async function closeBrowser() {
  if (browserInstance) {
    const instance = browserInstance;
    browserInstance = null;
    browserPromise = null;
    await instance.close().catch(() => {});
  }
}

module.exports = { browserFetchHtml, closeBrowser, isChallenge };
