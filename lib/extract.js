'use strict';

const cheerio = require('cheerio');
const crypto = require('crypto');
const {
  cleanText, truncate, firstSentence, normalizeUrl, isPrivateHost, mapLimit
} = require('./util');
const {
  cleanHeadline, normalizeUrdu, isNewsTitle, urduSummary
} = require('./urdu');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const ARTICLE_TYPES = new Set([
  'NewsArticle', 'ReportageNewsArticle', 'Article', 'BlogPosting', 'AnalysisNewsArticle',
  'OpinionNewsArticle', 'ReviewNewsArticle', 'BackgroundNewsArticle'
]);

const BAD_IMAGE_WORDS = /(logo|icon|favicon|sprite|placeholder|default[-_]?avatar|avatar|author|profile|blank|pixel|spacer|1x1|loader|loading|badge|emoji|transparent)/i;
const GOOD_IMAGE_WORDS = /(uploads?|media|images?|photos?|news|content|files?|story|article)\//i;

function absoluteUrl(raw, base) {
  if (!raw) return '';
  const value = String(raw).trim().replace(/^['"]|['"]$/g, '');
  if (!value) return '';
  if (/^data:image\//i.test(value)) return value.length > 3000 ? value : '';
  if (/^(javascript|mailto|tel|blob):/i.test(value)) return '';
  try {
    const u = new URL(value, base);
    if (!/^https?:$/.test(u.protocol)) return '';
    return u.toString();
  } catch {
    return '';
  }
}

function absoluteImage(raw, base) {
  if (!raw) return '';
  if (/^data:image\//i.test(raw)) return raw.length > 3000 ? raw : '';
  try {
    const u = new URL(String(raw).trim(), base);
    if (!/^https?:$/.test(u.protocol)) return '';
    return u.toString();
  } catch {
    return '';
  }
}

function metaContent($, ...keys) {
  for (const key of keys) {
    const safe = String(key).replace(/"/g, '\\"');
    const value =
      $(`meta[property="${safe}"]`).attr('content') ||
      $(`meta[name="${safe}"]`).attr('content') ||
      $(`meta[itemprop="${safe}"]`).attr('content') ||
      $(`meta[http-equiv="${safe}"]`).attr('content');
    if (value && cleanText(value)) return cleanText(value);
  }
  return '';
}

function bestFromSrcset(srcset) {
  if (!srcset) return '';
  const parts = String(srcset).split(',').map((s) => s.trim()).filter(Boolean);
  let best = '';
  let bestWeight = -1;
  for (const part of parts) {
    const bits = part.split(/\s+/);
    const url = bits[0];
    let weight = 1;
    if (bits[1]) {
      if (bits[1].endsWith('w')) weight = parseInt(bits[1], 10) || 1;
      else if (bits[1].endsWith('x')) weight = (parseFloat(bits[1]) || 1) * 1000;
    }
    if (weight > bestWeight) {
      bestWeight = weight;
      best = url;
    }
  }
  return best;
}

function scoreImage(url, node, $) {
  if (!url) return -999;
  if (url.startsWith('data:')) return url.length > 20000 ? 4 : -999;
  let score = 0;
  if (/\.(jpe?g|png|webp|avif)(\?|#|$)/i.test(url)) score += 4;
  if (/\.svg(\?|#|$)/i.test(url)) score -= 4;
  if (BAD_IMAGE_WORDS.test(url)) score -= 9;
  if (GOOD_IMAGE_WORDS.test(url)) score += 2;
  if (node && $) {
    const $node = $(node);
    const w = parseInt($node.attr('width') || '0', 10);
    const h = parseInt($node.attr('height') || '0', 10);
    if (w >= 300 || h >= 180) score += 4;
    else if (w > 0 && w < 90) score -= 6;
    const cls = `${$node.attr('class') || ''} ${$node.parent().attr('class') || ''}`;
    if (/(thumb|featured|main|hero|story|news|card)/i.test(cls)) score += 2;
    if ($node.closest('article').length) score += 2;
  }
  score += Math.min(url.length, 160) / 160;
  return score;
}

function mediaIn($, root, baseUrl) {
  const found = [];
  const add = (raw, node) => {
    const url = absoluteImage(raw, baseUrl);
    if (!url) return;
    found.push({ url, score: scoreImage(url, node, $) });
  };

  if (root && root.is && root.is('img, source')) addFromNode(root);
  root.find('img, source').each((_, el) => addFromNode($(el)));
  root.find('[style*="background-image"]').slice(0, 6).each((_, el) => {
    const style = $(el).attr('style') || '';
    const m = style.match(/background-image\s*:\s*url\((['"]?)(.*?)\1\)/i);
    if (m) add(m[2], el);
  });
  /* Lazy background images (Khabrain and other WordPress themes). */
  root.find('[data-bgsrc],[data-bg],[data-background],[data-bg-image],[data-lazy-bg]').slice(0, 10).each((_, el) => {
    const $el = $(el);
    const raw = $el.attr('data-bgsrc') || $el.attr('data-bg') || $el.attr('data-background') ||
      $el.attr('data-bg-image') || $el.attr('data-lazy-bg');
    if (raw) add(raw, el);
  });
  root.find('noscript').each((_, el) => {
    const inner = $(el).html() || '';
    if (!inner || !/<img/i.test(inner)) return;
    try {
      const $$ = cheerio.load(inner);
      $$('img').each((__, img) => {
        const raw = $$(img).attr('src') || bestFromSrcset($$(img).attr('srcset'));
        add(raw, img);
      });
    } catch { /* ignore */ }
  });

  function addFromNode($node) {
    const tag = ($node.prop('tagName') || '').toLowerCase();
    if (tag === 'source') {
      add(bestFromSrcset($node.attr('data-srcset') || $node.attr('srcset')), $node);
      return;
    }
    const raw =
      $node.attr('data-src') ||
      $node.attr('data-lazy-src') ||
      $node.attr('data-original') ||
      $node.attr('data-url') ||
      $node.attr('data-echo') ||
      $node.attr('data-thumb') ||
      $node.attr('src') ||
      bestFromSrcset($node.attr('data-srcset') || $node.attr('srcset'));
    add(raw, $node);
  }

  const deduped = new Map();
  for (const entry of found) {
    const prev = deduped.get(entry.url);
    if (!prev || entry.score > prev.score) deduped.set(entry.url, entry);
  }
  return [...deduped.values()].sort((a, b) => b.score - a.score);
}

function walkJsonLd(nodes) {
  const out = [];
  const visit = (node) => {
    if (!node) return;
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (typeof node !== 'object') return;
    out.push(node);
    if (node['@graph']) visit(node['@graph']);
    if (node.itemListElement) visit(node.itemListElement);
    if (node.mainEntity) visit(node.mainEntity);
    if (node.item) visit(node.item);
  };
  visit(nodes);
  return out;
}

function jsonLdNodes($) {
  const collected = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    let raw = $(el).contents().text() || $(el).html() || '';
    if (!raw) return;
    raw = raw.trim();
    try {
      collected.push(...walkJsonLd(JSON.parse(raw)));
    } catch {
      try {
        collected.push(...walkJsonLd(JSON.parse(raw.replace(/[\u0000-\u001f]+/g, ' '))));
      } catch { /* ignore malformed JSON-LD */ }
    }
  });
  return collected;
}

function hasType(node, types) {
  let value = node && node['@type'];
  if (!value) return false;
  if (!Array.isArray(value)) value = [value];
  return value.some((t) => types.has(String(t)));
}

function ldImage(node) {
  if (!node) return '';
  let image = node.image || node.thumbnailUrl || node.thumbnail;
  if (!image) return '';
  if (Array.isArray(image)) image = image[0];
  if (image && typeof image === 'object') image = image.url || image.contentUrl || '';
  return typeof image === 'string' ? image : '';
}

function ldUrl(node) {
  if (!node) return '';
  let url = node.url || node.mainEntityOfPage || node['@id'] || '';
  if (url && typeof url === 'object') url = url['@id'] || url.url || '';
  return typeof url === 'string' ? url : '';
}

function ldDescription(node) {
  if (!node) return '';
  const value = node.description || node.abstract || '';
  return cleanText(typeof value === 'string' ? value : '');
}

function feedItems($, baseUrl) {
  const channelTitle = cleanText($('channel > title').first().text() || $('feed > title').first().text());
  const items = [];
  $('item, entry').each((index, el) => {
    const $item = $(el);
    const title = cleanHeadline($item.find('title').first().text(), channelTitle);
    if (!title) return;
    let link = cleanText($item.find('link').first().text());
    if (!link) link = $item.find('link').first().attr('href') || '';
    let image = '';
    const enclosure = $item.find('enclosure').first().attr('url') || '';
    if (enclosure && /image\//i.test($item.find('enclosure').first().attr('type') || enclosure)) image = enclosure;
    if (!image) image = $item.find('media\\:content, media\\:thumbnail').first().attr('url') || '';
    if (!image) {
      const desc = $item.find('description, summary, content').first().text() || '';
      if (desc) {
        const $$ = cheerio.load(desc);
        image = $$('img').first().attr('src') || '';
      }
    }
    const summary = urduSummary(
      cheerio.load($item.find('description, summary, content').first().text() || '').text(),
      400
    );
    const date = cleanText($item.find('pubDate, updated, published').first().text());
    items.push({
      title,
      url: normalizeUrl(link, baseUrl),
      image: absoluteImage(image, baseUrl),
      summary: truncate(summary, 400),
      published: date,
      order: index,
      score: 12
    });
  });
  return { siteName: channelTitle, items };
}

function isArticleHref(href, pageUrl) {
  let u;
  let p;
  try {
    u = new URL(href);
    p = new URL(pageUrl);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(u.protocol)) return false;
  const host = (h) => h.replace(/^www\./i, '').toLowerCase();
  const a = host(u.hostname);
  const b = host(p.hostname);
  const sameDomain = a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
  if (!sameDomain) return false;
  const path = u.pathname.toLowerCase();
  if (!path || path === '/') return false;
  if (u.href === p.href) return false;
  if (/\.(jpe?g|png|gif|webp|avif|svg|pdf|mp4|mp3|zip|rar|css|js|json|xml)$/i.test(path)) return false;
  if (/\/(tag|tags|category|categories|author|authors|search|photo|photos|gallery|galleries|page|feed|rss|about|contact|privacy|terms|advert|advertisement|subscribe|login|signup|register|newsletter|sitemap)(\/|$)/i.test(path)) return false;
  if (/(\/wp-|wp-admin|wp-json|xmlrpc)/i.test(path)) return false;
  if (path.length < 8) return false;
  return true;
}

const NAV_TITLES = new Set([
  'home', 'news', 'latest', 'more', 'read more', 'learn more', 'see more', 'view all',
  'ہوم', 'خبریں', 'تازہ ترین', 'مزید', 'مزید پڑھیں', 'مزید دیکھیں', 'تمام', 'دیکھیں',
  'ویڈیو', 'تصاویر', 'کھیل', 'کاروبار', 'دنیا', 'پاکستان'
]);

function goodTitle(title) {
  const t = cleanHeadline(title);
  if (!t) return '';
  if (t.length < 16) return '';
  if (NAV_TITLES.has(t.toLowerCase())) return '';
  if (/^(read more|learn more|see more|view all)$/i.test(t)) return '';
  if (/^(مزید پڑھیں|مزید دیکھیں|مزید)$/u.test(t)) return '';
  return truncate(t, 220, '');
}

function closestWithMedia($, start, baseUrl) {
  let node = start;
  for (let depth = 0; depth < 5 && node && node.length; depth += 1) {
    const media = mediaIn($, node, baseUrl);
    if (media.length) return { node, media };
    node = node.parent();
  }
  return { node: start, media: mediaIn($, start, baseUrl) };
}

function summaryIn($, container, title) {
  let summary = '';
  container.find('p').each((_, el) => {
    if (summary) return;
    const t = cleanText($(el).text());
    if (t.length >= 45 && t.length <= 500 && t !== title) summary = t;
  });
  if (!summary) {
    const t = cleanText(container.text());
    if (t.length > title.length + 40) {
      summary = t.replace(title, '').trim();
    }
  }
  return truncate(summary, 400);
}

function domCards($, pageUrl) {
  const found = new Map();
  const titleSeen = new Set();

  const push = (candidate) => {
    if (!candidate || !candidate.title || !candidate.url) return;
    if (!isArticleHref(candidate.url, pageUrl)) return;
    const title = goodTitle(candidate.title);
    if (!title) return;
    const titleKey = title.replace(/\s+/g, ' ').toLowerCase().slice(0, 90);
    const existing = found.get(candidate.url);
    if (existing) {
      if (!existing.image && candidate.image) existing.image = candidate.image;
      if (!existing.summary && candidate.summary) existing.summary = candidate.summary;
      if (title.length > (existing.title || '').length + 8 && !/…|\.\.\.$/.test(title)) {
        existing.title = title;
      }
      existing.score = Math.max(existing.score, candidate.score);
      return;
    }
    if (titleSeen.has(titleKey)) return;
    titleSeen.add(titleKey);
    found.set(candidate.url, { ...candidate, title });
  };

  // 1) Semantic article cards
  $('article').each((index, el) => {
    const $el = $(el);
    if ($el.parents('article').length) return;
    const $heading = $el.find('h1,h2,h3,h4').first();
    let title = cleanText($heading.text());
    let href = '';
    const $headingLink = $heading.closest('a[href]');
    if ($headingLink.length) href = $headingLink.attr('href');
    if (!href) {
      $el.find('a[href]').each((_, a) => {
        if (href) return;
        const txt = cleanText($(a).text());
        if (txt.length >= 20 && !/^(مزید|read more)/i.test(txt)) href = $(a).attr('href');
      });
    }
    if (!href) return;
    const url = normalizeUrl(href, pageUrl);
    if (!url) return;
    const media = mediaIn($, $el, pageUrl);
    push({
      title,
      url,
      image: media[0] ? media[0].url : '',
      summary: summaryIn($, $el, title),
      order: index,
      score: 13 + (media[0] ? 3 : 0) + (title.length >= 28 ? 1 : 0)
    });
  });

  // 2) Headline links anywhere on the page
  $('a[href]').each((index, el) => {
    const $a = $(el);
    if ($a.closest('nav,header,footer,aside').length) return;
    if ($a.closest('[class*="menu"],[class*="navbar"],[class*="breadcrumb"],[class*="pagination"],[class*="sidebar"],[class*="related"],[class*="social"],[class*="footer"],[class*="header"]').length) return;
    const url = normalizeUrl($a.attr('href'), pageUrl);
    if (!url || !isArticleHref(url, pageUrl)) return;

    const $heading = $a.find('h1,h2,h3,h4').first();
    let title = cleanText($heading.text());
    if (!title) {
      const $parentHeading = $a.parent().find('h1,h2,h3,h4').first();
      if ($parentHeading.length) title = cleanText($parentHeading.text());
    }
    if (!title && !$a.find('div,p,section').length) {
      const own = cleanText($a.text());
      if (own.length >= 20 && own.length <= 220) title = own;
    }
    if (!title) title = cleanText($a.attr('title') || $a.attr('aria-label') || '');
    if (!title) return;

    const { node, media } = closestWithMedia($, $a, pageUrl);
    push({
      title,
      url,
      image: media[0] ? media[0].url : '',
      summary: summaryIn($, node, title),
      order: 1000 + index,
      score: 8 + (media[0] ? 3 : 0) + ($heading.length ? 3 : 0)
    });
  });

  const cards = [...found.values()].filter((c) => c.score >= 8);
  cards.sort((a, b) => a.order - b.order);
  return cards;
}

function ldCards($, baseUrl) {
  const nodes = jsonLdNodes($);
  const cards = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    if (node['@type'] && String(node['@type']).includes('ListItem')) {
      const item = node.item;
      if (!item) continue;
      const url = normalizeUrl(typeof item === 'string' ? item : ldUrl(item), baseUrl);
      const title = cleanText(typeof item === 'object' ? (item.name || item.headline || '') : '');
      const image = typeof item === 'object' ? ldImage(item) : '';
      if (url && title) {
        cards.push({ title, url, image: absoluteImage(image, baseUrl), summary: '', order: 5000 + cards.length, score: 12 });
      }
    }
    if (hasType(node, ARTICLE_TYPES)) {
      const url = normalizeUrl(ldUrl(node) || baseUrl, baseUrl);
      const title = cleanText(node.headline || node.name || '');
      if (url && title) {
        cards.push({
          title,
          url,
          image: absoluteImage(ldImage(node), baseUrl),
          summary: truncate(ldDescription(node), 400),
          published: node.datePublished || '',
          order: 5000 + cards.length,
          score: 14
        });
      }
    }
  }
  return cards;
}

function mergeCards(primary, secondary) {
  const byUrl = new Map();
  const byTitle = new Map();
  for (const card of [...primary, ...secondary]) {
    if (!card || !card.url || !card.title) continue;
    const existing = byUrl.get(card.url) || byTitle.get(card.title.slice(0, 80));
    if (existing) {
      if (!existing.image && card.image) existing.image = card.image;
      if (!existing.summary && card.summary) existing.summary = card.summary;
      if (!existing.published && card.published) existing.published = card.published;
      if ((card.title || '').length > (existing.title || '').length + 8) existing.title = card.title;
      existing.score = Math.max(existing.score, card.score);
      continue;
    }
    byUrl.set(card.url, card);
    byTitle.set(card.title.slice(0, 80), card);
  }
  return [...byUrl.values()].sort((a, b) => a.order - b.order);
}

function preloadImage($, baseUrl) {
  let found = '';
  $('link[rel="preload"][as="image"], link[rel="preload"][imagesrcset]').each((_, el) => {
    if (found) return;
    const $el = $(el);
    const srcset = $el.attr('imagesrcset') || '';
    const raw = $el.attr('href') || (srcset ? srcset.split(',')[0].trim().split(/\s+/)[0] : '');
    const url = absoluteImage(raw, baseUrl);
    if (url && !BAD_IMAGE_WORDS.test(url)) found = url;
  });
  return found;
}

function pickArticleImage($, baseUrl) {
  const candidates = [
    preloadImage($, baseUrl),
    metaContent($, 'og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src'),
    ...jsonLdNodes($).filter((n) => hasType(n, ARTICLE_TYPES) || n.image).map((n) => ldImage(n))
  ].filter(Boolean);
  let best = '';
  let bestScore = -999;
  for (const raw of candidates) {
    const url = absoluteImage(raw, baseUrl);
    const score = scoreImage(url, null, $) + 10;
    if (score > bestScore) {
      bestScore = score;
      best = url;
    }
  }
  if (best) return best;
  const scope = $('article, main, [role="main"]').first().length ? $('article, main, [role="main"]').first() : $('body');
  const media = mediaIn($, scope, baseUrl);
  return media[0] ? media[0].url : '';
}

/* Strict picker used while enriching listing cards: only the article's own
   declared image counts, never a thumbnail from a related-posts block. */
function pickEnrichImage($, baseUrl) {
  const meta = metaContent($, 'og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src');
  if (meta) {
    const url = absoluteImage(meta, baseUrl);
    if (url) return url;
  }
  const preloaded = preloadImage($, baseUrl);
  if (preloaded) return preloaded;
  const scope = $('.entry-content, .post-content, .article-body, .story-content, .news-content, .content-body').first();
  if (scope.length) {
    const media = mediaIn($, scope, baseUrl).filter((entry) => !BAD_IMAGE_WORDS.test(entry.url));
    if (media.length) return media[0].url;
  }
  return '';
}

function articleParagraphs($) {
  const scopes = ['article', 'main', '[role="main"]', '.story-content', '.article-body', '.entry-content', '.post-content', '.news-content', '.content-body', '.detail-content'];
  const seen = new Set();
  const paragraphs = [];
  for (const selector of scopes) {
    const node = $(selector).first();
    if (!node.length) continue;
    node.find('p').each((_, el) => {
      const text = cleanText($(el).text());
      if (text.length < 45 || seen.has(text)) return;
      seen.add(text);
      paragraphs.push(text);
    });
    if (paragraphs.length >= 4) break;
  }
  return paragraphs;
}

function extractArticle($, pageUrl, siteName) {
  const title = cleanText(
    $('h1').first().text() ||
    metaContent($, 'og:title', 'twitter:title') ||
    $('title').text()
  );
  if (!title) return [];
  const description = metaContent($, 'og:description', 'twitter:description', 'description') || articleParagraphs($)[0] || '';
  const paragraphs = articleParagraphs($);
  const content = paragraphs.length ? paragraphs.join(' ') : description;
  return [{
    title,
    url: normalizeUrl(metaContent($, 'og:url') || pageUrl, pageUrl) || pageUrl,
    image: pickArticleImage($, pageUrl),
    summary: truncate(content || description, 500),
    content: truncate(content, 1200),
    source: new URL(pageUrl).hostname.replace(/^www\./i, ''),
    sourceName: siteName,
    published: metaContent($, 'article:published_time', 'datePublished'),
    order: 0,
    score: 20
  }];
}

function articlePageScore($, pageUrl) {
  const ogType = metaContent($, 'og:type').toLowerCase();
  if (ogType === 'article' || ogType === 'newsarticle') return 10;
  const nodes = jsonLdNodes($);
  if (nodes.some((n) => hasType(n, ARTICLE_TYPES))) return 8;
  let score = 0;
  if ($('h1').length === 1) score += 1;
  const path = new URL(pageUrl).pathname;
  if (path.length > 25 && (/-/.test(path) || /\d{4}\/\d{2}/.test(path))) score += 1;
  const longParas = $('article p, main p').filter((_, el) => cleanText($(el).text()).length > 120).length;
  if (longParas >= 3) score += 2;
  if (path.split('/').filter(Boolean).length >= 4) score += 1;
  return score >= 4 ? score : 0;
}

function pageSiteName($, pageUrl) {
  return cleanText(
    metaContent($, 'og:site_name', 'application-name') ||
    $('title').text().split(/[|\-–—]/).pop() ||
    new URL(pageUrl).hostname.replace(/^www\./i, '')
  );
}

async function fetchHtml(url, timeout = 15000) {
  if (!/^https?:/i.test(String(url || ''))) throw new Error('Only http:// and https:// URLs are supported.');
  const parsed = new URL(url);
  if (isPrivateHost(parsed.hostname)) throw new Error('Local/private URLs are blocked.');
  const res = await fetch(parsed.toString(), {
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.5,*/*;q=0.2',
      'Accept-Language': 'ur-PK,ur;q=0.9,en-US;q=0.7,en;q=0.6',
      'Cache-Control': 'no-cache'
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeout)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const html = await res.text();
  if (!html || html.length < 80) throw new Error('Page returned no readable content.');
  if (html.length > 9_000_000) throw new Error('Page is too large.');
  return { html, finalUrl: res.url || parsed.toString(), contentType };
}

async function extractListing(url, options = {}) {
  const maxItems = Math.max(1, Math.min(40, Number(options.maxItems) || 15));
  const fetcher = typeof options.fetcher === 'function'
    ? options.fetcher
    : (target, timeout) => fetchHtml(target, timeout);
  const { html, finalUrl, contentType } = await fetcher(url, options.timeout || 15000);

  if (/rss|atom|xml/i.test(contentType) || /^\s*<\?xml|^\s*<rss|^\s*<feed/i.test(html)) {
    if (!/<rss|<feed|<rdf:RDF/i.test(html)) throw new Error('This URL is not a news page or feed.');
    const $ = cheerio.load(html, { xmlMode: true });
    const { siteName, items } = feedItems($, finalUrl);
    if (!items.length) throw new Error('No news items found in this feed.');
    return {
      pageType: 'feed',
      siteName: siteName || new URL(finalUrl).hostname.replace(/^www\./i, ''),
      pageTitle: siteName,
      items: items.slice(0, maxItems).map((i) => ({
        ...i,
        source: new URL(i.url || finalUrl).hostname.replace(/^www\./i, ''),
        sourceName: siteName
      }))
    };
  }

  if (contentType && !/html|text\/plain/.test(contentType)) {
    throw new Error(`Unsupported content type: ${contentType.split(';')[0]}`);
  }

  const $ = cheerio.load(html);
  $('script:not([type="application/ld+json"]), style, iframe, svg, canvas, form').remove();
  const siteName = pageSiteName($, finalUrl);
  const pageTitle = cleanText($('title').text());

  const dom = domCards($, finalUrl);
  const ld = ldCards($, finalUrl);
  let cards = mergeCards(ld, dom);
  cards = cards.filter((card) => card.title && card.url && isArticleHref(card.url, finalUrl));

  const articleScore = articlePageScore($, finalUrl);

  /* A listing page often declares og:type=article and carries an <h1>, so only
     treat the page as a single article when it does not expose a card grid. */
  if (articleScore >= 6 && cards.length <= 2) {
    const article = extractArticle($, finalUrl, siteName);
    if (article.length) {
      return { pageType: 'article', siteName, pageTitle, items: article.map((i) => ({ ...i, source: new URL(i.url).hostname.replace(/^www\./i, '') })) };
    }
  }

  if (cards.length === 0) {
    const article = extractArticle($, finalUrl, siteName);
    if (article.length) {
      return { pageType: 'article', siteName, pageTitle, items: article.map((i) => ({ ...i, source: new URL(i.url).hostname.replace(/^www\./i, '') })) };
    }
    throw new Error('No news items could be found on this page.');
  }

  if (cards.length === 1 && articleScore >= 3) {
    const article = extractArticle($, finalUrl, siteName);
    if (article.length) {
      return { pageType: 'article', siteName, pageTitle, items: article.map((i) => ({ ...i, source: new URL(i.url).hostname.replace(/^www\./i, '') })) };
    }
  }

  cards = cards.slice(0, maxItems);

  if (options.enrich !== false) {
    let budget = Math.min(10, cards.length);
    const needs = cards
      .map((card, index) => ({ card, index }))
      .filter(({ card }) => (
        !card.image ||
        !card.summary ||
        card.summary.length < 70 ||
        /(\.\.\.|…)\s*$/.test(card.title || '')
      ))
      .slice(0, budget);
    await mapLimit(needs, 3, async ({ card }) => {
      try {
        const detail = await fetcher(card.url, 20000);
        const $$ = cheerio.load(detail.html);
        if (/(\.\.\.|…)\s*$/.test(card.title || '')) {
          const fullTitle = cleanText(metaContent($$, 'og:title', 'twitter:title') || $$('h1').first().text());
          if (fullTitle.length > card.title.length + 4) card.title = fullTitle;
        }
        if (!card.image) card.image = pickEnrichImage($$, card.url);
        if (!card.summary || card.summary.length < 70) {
          card.summary = truncate(
            metaContent($$, 'og:description', 'twitter:description', 'description') ||
            articleParagraphs($$)[0] || card.summary || '',
            400
          );
        }
        if (!card.sourceName) card.sourceName = pageSiteName($$, card.url);
      } catch { /* keep listing data */ }
    });
  }

  return {
    pageType: 'listing',
    siteName,
    pageTitle,
    items: cards.map((card) => ({
      title: card.title,
      url: card.url,
      image: card.image || '',
      summary: truncate(card.summary || '', 400),
      content: truncate(card.summary || '', 400),
      source: new URL(card.url).hostname.replace(/^www\./i, ''),
      sourceName: siteName,
      published: card.published || '',
      order: card.order
    }))
  };
}

function makeId() {
  return crypto.randomUUID();
}

async function extractFromUrls(urls, options = {}) {
  const list = [...new Set((Array.isArray(urls) ? urls : [urls]).map((u) => String(u || '').trim()).filter(Boolean))];
  if (!list.length) throw new Error('At least one news page URL is required.');
  if (list.length > 12) throw new Error('Please extract 12 URLs or fewer at a time.');

  const wanted = Math.max(1, Math.min(60, Number(options.maxItems) || 24));
  const warnings = [];
  const all = [];
  const seenUrls = new Set();
  const seenTitles = new Set();
  let skipped = 0;

  const results = await mapLimit(list, 3, async (url) => {
    try {
      const result = await extractListing(url, options);
      return { url, result };
    } catch (error) {
      return { url, error };
    }
  });

  for (const entry of results) {
    if (entry.error) {
      warnings.push(`${entry.url} — صفحہ کھل نہیں سکا`);
      continue;
    }
    for (const item of entry.result.items) {
      if (!item.title || !item.url) continue;
      if (!/^https?:/i.test(item.url)) continue;
      const title = cleanHeadline(item.title, item.sourceName || entry.result.siteName);
      if (!isNewsTitle(title, item.sourceName || entry.result.siteName)) {
        skipped += 1;
        continue;
      }
      const titleKey = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 70);
      if (seenUrls.has(item.url) || (titleKey && seenTitles.has(titleKey))) continue;
      seenUrls.add(item.url);
      if (titleKey) seenTitles.add(titleKey);
      const summary = urduSummary(item.summary || item.content || '', 500);
      all.push({
        id: makeId(),
        title: truncate(title, 220, ''),
        summary,
        content: urduSummary(item.content || item.summary || summary, 900),
        image: item.image || '',
        url: item.url,
        source: item.source || '',
        sourceName: cleanText(item.sourceName || entry.result.siteName || ''),
        published: item.published || '',
        pageType: entry.result.pageType,
        extractedFrom: entry.url
      });
      if (all.length >= wanted) break;
    }
    if (all.length >= wanted) break;
  }

  if (skipped > 0) {
    warnings.push(`${skipped} غیر اردو یا نامکمل اندراج نظر انداز کیے گئے`);
  }

  if (!all.length) {
    throw new Error(warnings[0] || 'ان لنکس پر کوئی اردو خبر نہیں ملی۔ کوئی دوسرا خبروں کا صفحہ آزمائیں۔');
  }

  return {
    count: all.length,
    items: all,
    warnings,
    sources: results.filter((r) => r.result).map((r) => ({
      url: r.url,
      pageType: r.result.pageType,
      siteName: r.result.siteName,
      count: r.result.items.length
    }))
  };
}

module.exports = {
  extractFromUrls,
  extractListing,
  fetchHtml,
  pickArticleImage,
  articleParagraphs,
  absoluteImage,
  mediaIn
};
