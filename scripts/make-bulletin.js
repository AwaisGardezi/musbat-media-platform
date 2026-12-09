'use strict';

/**
 * Renders the extracted news batch into Musbat Media bulletin images.
 *
 *   node scripts/make-bulletin.js [input.json] [--lead <n>] [--issue 1847] [--year 12]
 *
 * Output: output/bulletin-<stamp>-<page>.png + output/bulletin-manifest.json
 */

const fs = require('fs');
const path = require('path');

const { renderBulletin, closeBrowser } = require('../lib/bulletin');
const { attachImageData } = require('../lib/images');
const { buildMessages } = require('../lib/message');
const { formatUrduDate, todayUrdu } = require('../lib/util');

const ROOT = path.join(__dirname, '..');

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  return value && !value.startsWith('--') ? value : fallback;
}

const input = process.argv[2] && !process.argv[2].startsWith('--')
  ? path.resolve(process.argv[2])
  : path.join(ROOT, 'output/extract-batch.json');
const LEAD_INDEX = Number(argValue('--lead', 0));
const ISSUE = argValue('--issue', '1847');
const YEAR = argValue('--year', '12');

(async () => {
  const data = JSON.parse(fs.readFileSync(input, 'utf8'));
  if (!Array.isArray(data.items) || !data.items.length) {
    throw new Error(`No items in ${input}`);
  }

  const items = data.items.map((item, index) => ({
    ...item,
    id: item.id || `news-${String(index + 1).padStart(2, '0')}`,
    content: item.content || item.summary || ''
  }));

  const options = {
    date: formatUrduDate(new Date()),
    issue: ISSUE,
    year: YEAR,
    brandUrdu: 'مثبت میڈیا نیوز',
    brandEnglish: 'MASBAT MEDIA NEWS',
    facebook: 'facebook.com/Masbatmedia',
    tagline: 'خبریں وہ، جو آپ تک پہنچیں!',
    leadId: Number.isFinite(LEAD_INDEX) && LEAD_INDEX >= 0 && LEAD_INDEX < items.length
      ? items[LEAD_INDEX].id
      : ''
  };

  console.log(`Preparing ${items.length} items (lead: ${options.leadId || 'first'})…`);
  const withImages = await attachImageData(items);
  const missing = withImages.filter((i) => !i.imageData).length;
  console.log(`Images resolved: ${withImages.length - missing}/${withImages.length}`);

  const rendered = await renderBulletin(withImages, options);
  const messages = buildMessages(withImages, rendered.pages, rendered.options);

  const manifest = {
    generatedAt: new Date().toISOString(),
    source: path.relative(ROOT, input),
    itemCount: withImages.length,
    options: rendered.options,
    pageCount: rendered.pageCount,
    pages: rendered.pages.map((page, index) => ({
      ...page,
      caption: messages.captions[index] ? messages.captions[index].message : ''
    })),
    items: withImages.map((item) => ({
      id: item.id,
      title: item.title,
      sourceName: item.sourceName,
      url: item.url,
      image: item.image,
      hasImage: Boolean(item.imageData)
    }))
  };

  const manifestPath = path.join(ROOT, 'output/bulletin-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  rendered.pages.forEach((page) => {
    console.log(`  page ${page.page}/${page.totalPages}: ${page.filePath} (${page.width}x${page.height})`);
  });
  console.log(`Manifest: ${manifestPath}`);

  await closeBrowser();
})().catch(async (error) => {
  console.error('Bulletin render failed:', error.message);
  try { await closeBrowser(); } catch { /* ignore */ }
  process.exit(1);
});
