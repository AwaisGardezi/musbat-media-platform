'use strict';

const fs = require('fs');
const path = require('path');
const { isPrivateHost, sha1, mapLimit } = require('./util');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_BYTES = 10 * 1024 * 1024;
const cache = new Map();
let cacheBytes = 0;
const CACHE_LIMIT_BYTES = 120 * 1024 * 1024;

function extType(url) {
  const ext = String(url).split('?')[0].split('#')[0].split('.').pop().toLowerCase();
  return {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
    gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp'
  }[ext] || '';
}

function imageCandidates(rawUrl) {
  const list = [];
  try {
    const u = new URL(rawUrl);
    const m = u.pathname.match(/^(.*)-(\d{2,4})x(\d{2,4})(\.(?:jpe?g|png|webp|avif))$/i);
    if (m) {
      list.push(`${u.origin}${m[1]}-800x600${m[4]}${u.search}`);
      list.push(`${u.origin}${m[1]}${m[4]}${u.search}`);
    }
    if (u.search && (u.searchParams.has('w') || u.searchParams.has('width'))) {
      const copy = new URL(u);
      if (copy.searchParams.has('w')) copy.searchParams.set('w', '1200');
      if (copy.searchParams.has('width')) copy.searchParams.set('width', '1200');
      list.push(copy.toString());
    }
    list.push(u.toString());
  } catch {
    list.push(rawUrl);
  }
  return [...new Set(list.filter(Boolean))];
}

async function fetchImageBuffer(rawUrl, referer = '', timeout = 12000) {
  if (!/^https?:/i.test(String(rawUrl || ''))) throw new Error('Invalid image URL.');
  const parsed = new URL(rawUrl);
  if (isPrivateHost(parsed.hostname)) throw new Error('Private image URL blocked.');
  const res = await fetch(parsed.toString(), {
    headers: {
      'User-Agent': UA,
      Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9,ur;q=0.8',
      Referer: referer || parsed.origin,
      'Cache-Control': 'no-cache'
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeout)
  });
  if (!res.ok) throw new Error(`Image HTTP ${res.status}`);
  const declared = parseInt(res.headers.get('content-length') || '0', 10);
  if (declared > MAX_BYTES) throw new Error('Image is too large.');
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error('Empty image.');
  if (buf.length > MAX_BYTES) throw new Error('Image is too large.');
  let type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!type.startsWith('image/')) type = extType(parsed.toString());
  if (!type || !type.startsWith('image/')) throw new Error('Response is not an image.');
  if (type === 'image/svg+xml' && buf.length > 2 * 1024 * 1024) throw new Error('SVG image is too large.');
  return { buf, type, url: parsed.toString() };
}

async function fetchBestImageBuffer(rawUrl, referer = '', timeout = 12000) {
  const candidates = imageCandidates(rawUrl);
  let lastError = null;
  for (const candidate of candidates) {
    try {
      return await fetchImageBuffer(candidate, referer, timeout);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('Image could not be loaded.');
}

function cachePut(key, value) {
  if (cache.has(key)) {
    cacheBytes -= cache.get(key).size;
    cache.delete(key);
  }
  cache.set(key, value);
  cacheBytes += value.size;
  while (cacheBytes > CACHE_LIMIT_BYTES && cache.size) {
    const oldest = cache.keys().next().value;
    cacheBytes -= cache.get(oldest).size;
    cache.delete(oldest);
  }
}

async function fetchImageData(rawUrl, referer = '') {
  if (!rawUrl) return '';
  if (/^data:image\//i.test(rawUrl)) return rawUrl;
  const key = `${sha1(rawUrl)}:${sha1(referer || '')}`;
  if (cache.has(key)) return cache.get(key).data;
  const { buf, type } = await fetchBestImageBuffer(rawUrl, referer);
  const data = `data:${type};base64,${buf.toString('base64')}`;
  cachePut(key, { data, size: buf.length });
  return data;
}

const LOCAL_MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif'
};

function localImageData(url) {
  if (!url.startsWith('/')) return '';
  let filePath = '';
  if (url.startsWith('/sample/')) {
    filePath = path.join(__dirname, '..', 'public', url.replace(/^\//, ''));
  } else if (url.startsWith('/output/')) {
    filePath = path.join(__dirname, '..', 'output', url.replace(/^\/output\//, ''));
  }
  if (!filePath || !fs.existsSync(filePath)) return '';
  const type = LOCAL_MIME[path.extname(filePath).toLowerCase()];
  if (!type) return '';
  return `data:${type};base64,${fs.readFileSync(filePath).toString('base64')}`;
}

async function attachImageData(items) {
  const copy = items.map((item) => ({ ...item }));
  await mapLimit(copy, 4, async (item) => {
    if (!item.image) {
      item.imageData = '';
      return;
    }
    try {
      const local = localImageData(item.image);
      item.imageData = local || await fetchImageData(item.image, item.url);
    } catch {
      item.imageData = '';
    }
  });
  return copy;
}

module.exports = { fetchImageBuffer, fetchBestImageBuffer, fetchImageData, attachImageData };
