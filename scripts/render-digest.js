'use strict';

/**
 * Renders a review-friendly HTML digest from an extract-batch JSON file.
 *   node scripts/render-digest.js [input.json] [output.html]
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const input = process.argv[2] || path.join(ROOT, 'output/extract-batch.json');
const output = process.argv[3] || path.join(ROOT, 'output/news-digest.html');

const data = JSON.parse(fs.readFileSync(input, 'utf8'));

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const groups = new Map();
for (const item of data.items) {
  const key = item.sourceName || item.source || 'خبر';
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push(item);
}

const cards = [...groups.entries()].map(([source, items]) => `
  <section class="group">
    <header class="group-head">
      <h2>${esc(source)}</h2>
      <span class="badge">${items.length} خبریں</span>
    </header>
    <ol class="items">
      ${items.map((item) => `
      <li class="card">
        ${item.image ? `<div class="thumb"><img src="${esc(item.image)}" alt="" loading="lazy" referrerpolicy="no-referrer"></div>` : '<div class="thumb empty">تصویر نہیں</div>'}
        <div class="body">
          <h3>${esc(item.title)}</h3>
          ${item.summary ? `<p>${esc(item.summary)}</p>` : ''}
          <div class="meta">
            <span class="date">${esc(item.date || '')}</span>
            <a href="${esc(item.url)}" target="_blank" rel="noopener">${esc(item.url.replace(/^https?:\/\/(www\.)?/, ''))}</a>
          </div>
        </div>
      </li>`).join('')}
    </ol>
  </section>`).join('');

const html = `<!DOCTYPE html>
<html lang="ur" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>خبروں کا خلاصہ — ${esc((data.generatedAt || '').slice(0, 10))}</title>
<style>
  :root{
    --bg:#f6f7f9; --card:#ffffff; --ink:#16181d; --muted:#6b7280;
    --line:#e5e7eb; --accent:#0f7b5f; --accent-soft:#e8f5f0;
  }
  *{box-sizing:border-box}
  body{
    margin:0; padding:32px 20px 56px; background:var(--bg); color:var(--ink);
    font-family:"Noto Nastaliq Urdu","Jameel Noori Nastaleeq","Urdu Typesetting",system-ui,"Segoe UI",Tahoma,sans-serif;
    line-height:2;
  }
  .wrap{max-width:960px;margin:0 auto}
  .page-head{
    background:var(--card); border:1px solid var(--line); border-radius:16px;
    padding:22px 26px; margin-bottom:22px;
  }
  .page-head h1{margin:0 0 6px;font-size:26px;line-height:1.6}
  .page-head .sub{color:var(--muted);font-size:13px;line-height:1.9;font-family:system-ui,"Segoe UI",Tahoma,sans-serif;direction:ltr;text-align:right}
  .stats{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}
  .stat{background:var(--accent-soft);color:var(--accent);border-radius:10px;padding:6px 12px;font-size:12px;font-family:system-ui,sans-serif}
  .group{margin-bottom:28px}
  .group-head{display:flex;align-items:center;gap:12px;margin:0 0 12px;padding:0 4px}
  .group-head h2{font-size:18px;margin:0;font-weight:700}
  .badge{background:#111827;color:#fff;border-radius:999px;padding:2px 10px;font-size:11px;font-family:system-ui,sans-serif}
  .items{list-style:none;margin:0;padding:0;display:grid;gap:12px}
  .card{
    display:grid;grid-template-columns:132px 1fr;gap:16px;
    background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px;
  }
  .thumb{width:132px;height:96px;border-radius:10px;overflow:hidden;background:#eef1f4;display:flex;align-items:center;justify-content:center}
  .thumb img{width:100%;height:100%;object-fit:cover;display:block}
  .thumb.empty{color:#9aa3af;font-size:11px;font-family:system-ui,sans-serif}
  .body h3{margin:0 0 6px;font-size:16px;line-height:1.9;font-weight:700}
  .body p{margin:0 0 8px;font-size:13.5px;color:#374151;line-height:1.95}
  .meta{display:flex;gap:12px;align-items:center;flex-wrap:wrap;font-family:system-ui,sans-serif;font-size:11.5px;direction:ltr;justify-content:flex-end}
  .date{background:#f3f4f6;color:#374151;border-radius:6px;padding:1px 8px}
  .meta a{color:var(--accent);text-decoration:none;word-break:break-all}
  .meta a:hover{text-decoration:underline}
  @media (max-width:640px){
    .card{grid-template-columns:1fr}
    .thumb{width:100%;height:170px}
  }
</style>
</head>
<body>
<div class="wrap">
  <div class="page-head">
    <h1>آج کی تازہ خبریں — غیر مکرر فہرست</h1>
    <div class="sub">Generated ${esc(data.generatedAt || '')} · ${esc(String(data.elapsedMs || 0))} ms</div>
    <div class="stats">
      <span class="stat">${data.count} منفرد خبریں</span>
      <span class="stat">${data.dedupe ? data.dedupe.batchDuplicates : 0} اندرونی تکرار خارج</span>
      <span class="stat">${data.dedupe ? data.dedupe.historyDuplicates : 0} پہلے دیکھی گئی خبریں خارج</span>
      <span class="stat">${data.dedupe ? data.dedupe.staleDropped : 0} پرانی خبریں خارج</span>
    </div>
  </div>
  ${cards}
</div>
</body>
</html>`;

fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, html, 'utf8');
console.log(`Digest written: ${output} (${data.count} items, ${groups.size} sources)`);
