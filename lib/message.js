'use strict';

const { cleanText, truncate, formatUrduDate, compactLines } = require('./util');
const { normalizeUrdu } = require('./urdu');

const BRAND = 'مثبت میڈیا';
const HASHTAGS = '#مثبت_میڈیا #MusbatMedia';

function sourceLine(item) {
  return cleanText(item.sourceName || item.source || '');
}

function itemMessage(item, options = {}) {
  const date = options.date || formatUrduDate(new Date());
  const title = normalizeUrdu(item.title);
  const summary = truncate(normalizeUrdu(item.summary || item.content || ''), 480);
  const source = sourceLine(item);
  return compactLines([
    `*${BRAND} نیوز*`,
    '━━━━━━━━━━━━━━',
    `*${BRAND}:* ${title}`,
    '',
    summary,
    '',
    `🗓 ${date}${source ? `   |   🌐 ${source}` : ''}`,
    item.url ? `🔗 ${item.url}` : '',
    '',
    HASHTAGS
  ]);
}

function pageCaption(page, options = {}) {
  const date = options.date || formatUrduDate(new Date());
  const issue = options.issue || '1847';
  const year = options.year || '12';
  const lead = page.lead || null;
  const others = (page.gridItems || []).filter((i) => i !== lead);
  const lines = [
    `*${BRAND} نیوز*`,
    `🗓 ${date}   |   شمارہ: ${issue}   |   سال: ${year}`,
    '━━━━━━━━━━━━━━'
  ];
  if (lead) {
    lines.push(`🔴 *${normalizeUrdu(lead.title)}*`);
    if (lead.summary) lines.push(truncate(normalizeUrdu(lead.summary), 260));
    if (lead.url) lines.push(`🔗 ${lead.url}`);
    lines.push('');
  }
  if (others.length) {
    lines.push('*آج کی دیگر خبریں*:');
    others.slice(0, 10).forEach((item, index) => {
      lines.push(`${index + 1}. ${normalizeUrdu(item.title)}`);
    });
    lines.push('');
  }
  if (page.totalPages > 1) lines.push(`🖼 صفحہ ${page.page} / ${page.totalPages}`);
  else lines.push('🖼 مکمل بلیٹن ایک تصویر میں');
  lines.push('', HASHTAGS);
  return compactLines(lines);
}

function buildMessages(items, pages, options = {}) {
  const date = options.date || formatUrduDate(new Date());
  const itemMessages = items.map((item) => ({
    id: item.id,
    title: cleanText(item.title),
    url: item.url || '',
    image: item.image || '',
    message: itemMessage(item, { ...options, date })
  }));

  const captions = (pages || []).map((page) => {
    const lead = page.leadId ? items.find((i) => i.id === page.leadId) : null;
    const gridItems = (page.itemIds || []).map((id) => items.find((i) => i.id === id)).filter(Boolean);
    return {
      page: page.page,
      totalPages: page.totalPages,
      image: page.image,
      message: pageCaption({
        lead,
        gridItems,
        page: page.page,
        totalPages: page.totalPages
      }, { ...options, date })
    };
  });

  const combined = captions.map((c) => c.message).join('\n\n━━━━━━━━━━━━━━\n\n');
  return { items: itemMessages, captions, combined };
}

module.exports = { itemMessage, pageCaption, buildMessages, BRAND };
