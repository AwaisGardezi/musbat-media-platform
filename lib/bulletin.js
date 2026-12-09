'use strict';

const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');
const {
  cleanText, escapeHtml, truncate, splitSentences, formatUrduDate, todayUrdu
} = require('./util');
const { normalizeUrdu } = require('./urdu');

const FONT_DIR = path.join(__dirname, '..', 'public', 'fonts');
const OUTPUT_DIR = path.join(__dirname, '..', 'output');

const FONT_FILES = {
  nastaliq: 'NotoNastaliqUrdu.ttf',
  naskh: 'NotoNaskhArabic.ttf',
  anton: 'Anton-Regular.ttf'
};

const fontData = {};
for (const [key, file] of Object.entries(FONT_FILES)) {
  try {
    fontData[key] = fs.readFileSync(path.join(FONT_DIR, file)).toString('base64');
  } catch {
    fontData[key] = '';
  }
}

function fontFace(family, key, weight = '100 900') {
  if (!fontData[key]) return '';
  return `@font-face{font-family:'${family}';src:url(data:font/ttf;base64,${fontData[key]}) format('truetype');font-weight:${weight};font-style:normal;font-display:block;}`;
}

function fontFaceLink(family, key, weight = '100 900') {
  const file = FONT_FILES[key];
  if (!file) return '';
  return `@font-face{font-family:'${family}';src:url('/fonts/${file}') format('truetype');font-weight:${weight};font-style:normal;font-display:block;}`;
}

let browserPromise = null;

async function closeBrowser() {
  if (!browserPromise) return;
  const current = browserPromise;
  browserPromise = null;
  try {
    const browser = await current;
    await browser.close();
  } catch { /* ignore */ }
}

async function getBrowser() {
  if (!browserPromise) {
    browserPromise = puppeteer.launch({
      headless: 'new',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--font-render-hinting=none',
        '--force-color-profile=srgb',
        '--disable-dev-shm-usage'
      ]
    });
    browserPromise.then((browser) => {
      browser.on('disconnected', () => { browserPromise = null; });
    }).catch(() => { browserPromise = null; });
  }
  return browserPromise;
}

function globeSvg(size = 112) {
  return `
  <svg class="globe-svg" width="${size}" height="${size}" viewBox="0 0 140 140" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <defs>
      <radialGradient id="globeFill" cx="34%" cy="26%" r="82%">
        <stop offset="0%" stop-color="#dff3ff"/>
        <stop offset="38%" stop-color="#8fcdf7"/>
        <stop offset="70%" stop-color="#2f7cc4"/>
        <stop offset="100%" stop-color="#072f66"/>
      </radialGradient>
      <radialGradient id="globeShade" cx="72%" cy="82%" r="65%">
        <stop offset="0%" stop-color="#021a3c" stop-opacity=".55"/>
        <stop offset="100%" stop-color="#021a3c" stop-opacity="0"/>
      </radialGradient>
      <clipPath id="globeClip"><circle cx="70" cy="70" r="57"/></clipPath>
    </defs>
    <circle cx="70" cy="73" r="60" fill="#02122b" opacity=".45"/>
    <circle cx="70" cy="70" r="58" fill="url(#globeFill)" stroke="#eaf7ff" stroke-width="2.5"/>
    <g clip-path="url(#globeClip)" fill="none" stroke="#dbf1ff" stroke-width="1.15" opacity=".55">
      <ellipse cx="70" cy="70" rx="24" ry="57"/>
      <ellipse cx="70" cy="70" rx="43" ry="57"/>
      <ellipse cx="70" cy="70" rx="57" ry="20"/>
      <ellipse cx="70" cy="70" rx="57" ry="38"/>
      <line x1="13" y1="70" x2="127" y2="70"/>
    </g>
    <g clip-path="url(#globeClip)" fill="#f4fbff" opacity=".96">
      <path d="M62 62c7-4 17-2 21 5 4 7 0 16-6 24-5 7-11 7-14 0-3-8-8-17-6-23 1-3 3-5 5-6z"/>
      <path d="M57 43c6-6 18-6 25-1 5 4 4 9-2 12-7 3-17 1-22-3-3-3-3-6-1-8z"/>
      <path d="M82 44c12-6 27-2 31 8 3 8-6 16-15 20-9 4-18-1-20-9-1-7 0-15 4-19z"/>
      <path d="M29 45c5-5 12-2 13 5 1 6-3 13-8 15-5 2-8-2-8-8 0-4 1-9 3-12z"/>
      <path d="M33 76c6-3 11 2 9 10-2 7-8 13-12 11-4-3-4-10-2-15 1-3 3-5 5-6z"/>
    </g>
    <circle cx="70" cy="70" r="58" fill="url(#globeShade)"/>
    <circle cx="70" cy="70" r="58" fill="none" stroke="#f4fbff" stroke-width="2"/>
    <ellipse cx="54" cy="40" rx="24" ry="13" fill="#ffffff" opacity=".16" transform="rotate(-25 54 40)"/>
  </svg>`;
}

function facebookSvg() {
  return `
  <svg viewBox="0 0 24 24" width="26" height="26" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path fill="#ffffff" d="M17.5 8.5h-3V6.6c0-.8.2-1.4 1.5-1.4h1.6V2.1c-.3 0-1.2-.1-2.3-.1-2.3 0-3.8 1.4-3.8 3.9v2.6H8v3.1h3.5V22h3.5v-9.4h3l.5-3.1z"/>
  </svg>`;
}

function placeholderSvg() {
  return `
  <div class="ph">
    <svg viewBox="0 0 80 80" width="42" height="42" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <circle cx="40" cy="40" r="33" fill="none" stroke="#9fc9f3" stroke-width="2.5" opacity=".8"/>
      <ellipse cx="40" cy="40" rx="14" ry="33" fill="none" stroke="#9fc9f3" stroke-width="1.7" opacity=".65"/>
      <ellipse cx="40" cy="40" rx="33" ry="12" fill="none" stroke="#9fc9f3" stroke-width="1.7" opacity=".65"/>
      <path d="M35 35c5-3 11-1 12 4 1 5-3 10-7 14-3 3-6 2-7-2-2-5-3-11-1-14 1-1 2-2 3-2z" fill="#dceeff"/>
      <path d="M24 26c4-4 11-4 15-1 3 3 2 6-2 8-5 2-11 1-14-2-1-2-1-3 1-5z" fill="#dceeff"/>
    </svg>
    <b>مثبت میڈیا</b>
    <span>نیوز</span>
  </div>`;
}

function imgOrPlaceholder(src, alt, itemId = '') {
  if (src) {
    return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt || '')}" data-item-id="${escapeHtml(itemId)}" loading="eager">`;
  }
  return placeholderSvg();
}

function leadText(item) {
  const summary = cleanText(item.summary || item.content || '');
  const title = cleanText(item.title || '');
  const sentences = splitSentences(summary).filter((s) => {
    const a = s.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 40);
    const b = title.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 40);
    return !(a && b && (a === b || a.startsWith(b) || b.startsWith(a)));
  });
  let deck = sentences[0] || '';
  if (deck.length < 35 && sentences[1]) deck = `${deck} ${sentences[1]}`.trim();
  const used = new Set([deck]);
  const rest = sentences.filter((s) => !used.has(s)).join(' ');
  return {
    deck: truncate(deck, 165),
    body: truncate(rest, 265)
  };
}

function buildPageHtml({ pageIndex, totalPages, lead, gridItems, options }) {
  const date = options.date || todayUrdu();
  const fontCss = options.fontMode === 'link'
    ? [
      fontFaceLink('Nastaliq', 'nastaliq'),
      fontFaceLink('Naskh', 'naskh'),
      fontFaceLink('Anton', 'anton', '400')
    ].join('\n')
    : [
      fontFace('Nastaliq', 'nastaliq'),
      fontFace('Naskh', 'naskh'),
      fontFace('Anton', 'anton', '400')
    ].join('\n');
  const baseTag = options.baseUrl
    ? `<base href="${escapeHtml(String(options.baseUrl).replace(/\/+$/, ''))}/">`
    : '';
  const issue = String(options.issue || '1847');
  const year = String(options.year || '12');
  const brandUr = options.brandUrdu || 'مثبت میڈیا نیوز';
  const brandEn = options.brandEnglish || 'MASBAT MEDIA NEWS';
  const facebook = options.facebook || 'facebook.com/Masbatmedia';
  const tagline = options.tagline || 'خبریں وہ، جو آپ تک پہنچیں!';

  const grid = [...gridItems];
  const filler = grid.length % 2 === 1;
  const leadParts = lead ? leadText(lead) : null;
  const leadCaption = cleanText(lead && (lead.caption || lead.sourceName || lead.source)) || 'مثبت میڈیا نیوز';
  const rawSource = cleanText(lead && (lead.sourceName || lead.source));
  const kickerSource = rawSource && !/مثبت|musbat/i.test(rawSource) ? rawSource : 'تازہ ترین';
  const pageLabel = totalPages > 1 ? `<i class="sep">|</i><span class="page-no">صفحہ ${pageIndex + 1} از ${totalPages}</span>` : '';

  return `<!DOCTYPE html>
<html lang="ur" dir="rtl">
<head>
<meta charset="utf-8">
${baseTag}
<title>${escapeHtml(brandUr)} — ${escapeHtml(date)}</title>
<style>
${fontCss}

*{box-sizing:border-box;margin:0;padding:0;}
html,body{background:#dfe8f5;}
body{font-family:'Nastaliq','Naskh',serif;direction:rtl;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;}
.page{
  width:1200px;background:#ffffff;border:10px solid #08285c;overflow:hidden;position:relative;
  box-shadow:0 10px 40px rgba(4,22,52,.28);
}

/* ================= HEADER ================= */
.masthead{height:206px;position:relative;overflow:hidden;display:flex;flex-direction:column;
  background:linear-gradient(112deg,#02152f 0%,#062d61 24%,#0b4b96 48%,#073976 70%,#02152f 100%);}
.masthead:before{content:'';position:absolute;inset:0;background:
  radial-gradient(circle at 12% 18%,rgba(92,178,255,.38),transparent 33%),
  radial-gradient(circle at 88% 4%,rgba(69,147,235,.42),transparent 45%),
  radial-gradient(circle at 50% 120%,rgba(5,20,45,.75),transparent 65%);}
.masthead:after{content:'';position:absolute;inset:0;background:
  repeating-linear-gradient(116deg,transparent 0 72px,rgba(130,197,255,.075) 72px 74px);}
.streak{position:absolute;height:190%;width:22px;background:rgba(144,205,255,.10);transform:rotate(24deg);top:-40px;filter:blur(.3px);}
.streak.s1{left:24%;}
.streak.s2{left:31%;width:9px;opacity:.7;}
.streak.s3{right:26%;width:14px;opacity:.5;}
.brand-row{position:relative;z-index:2;height:164px;display:flex;align-items:center;gap:16px;padding:10px 24px 4px;direction:ltr;}
.globe-wrap{flex:0 0 118px;width:118px;height:118px;display:flex;align-items:center;justify-content:center;
  filter:drop-shadow(0 6px 10px rgba(0,0,0,.4));}
.en-banner{flex:0 1 500px;max-width:500px;height:74px;margin-left:4px;position:relative;
  display:flex;align-items:center;justify-content:center;border-radius:9px;
  background:linear-gradient(180deg,#ef3047 0%,#ce1129 52%,#a4081d 100%);
  border:2px solid #ff8d99;box-shadow:0 6px 18px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.42);}
.en-banner:before{content:'';position:absolute;inset:3px;border-radius:6px;border:1px solid rgba(255,255,255,.25);}
.en-banner span{position:relative;font-family:'Anton',Impact,sans-serif;font-size:41px;line-height:1;letter-spacing:1.6px;
  color:#fff;text-shadow:0 2px 3px rgba(70,0,4,.55);white-space:nowrap;}
.ur-brand{flex:1;min-width:0;direction:rtl;text-align:right;padding-right:4px;}
.ur-brand .mast{font-family:'Nastaliq',serif;font-weight:700;font-size:58px;line-height:1.32;color:#fff;
  text-shadow:0 3px 9px rgba(0,0,0,.48);white-space:nowrap;}
.ur-brand .under{display:flex;justify-content:flex-start;align-items:center;gap:10px;margin-top:4px;direction:rtl;padding-right:4px;}
.ur-brand .under span{font-family:'Naskh',serif;font-size:14px;font-weight:700;letter-spacing:.4px;color:#cfe6ff;}
.ur-brand .under b{height:1px;width:52px;background:#d7bd70;display:block;}
.date-bar{position:relative;z-index:2;height:42px;display:flex;align-items:center;justify-content:center;gap:14px;
  direction:rtl;background:linear-gradient(180deg,rgba(7,47,99,.6),rgba(2,17,39,.92));
  border-top:1px solid rgba(189,224,255,.45);border-bottom:2px solid #d9bd6a;
  color:#fff;font-family:'Naskh',serif;font-size:19px;font-weight:700;letter-spacing:.2px;}
.date-bar .sep{font-style:normal;color:#e7c873;font-weight:400;opacity:.9;}
.date-bar strong{font-weight:700;color:#fff;}
.date-bar .page-no{color:#dcecff;font-size:16px;}

/* ================= LEAD ================= */
.lead-wrap{padding:10px 12px 0;background:#fff;}
.lead{height:392px;border:2px solid #0a3068;background:#fff;display:flex;gap:18px;padding:15px 16px 13px;position:relative;}
.lead:before{content:'';position:absolute;top:0;right:0;height:5px;width:100%;background:linear-gradient(90deg,#c8102e 0%,#c8102e 22%,#0a3068 22%,#0a3068 100%);}
.lead-media{flex:0 0 330px;width:330px;align-self:flex-start;}
.lead-photo{height:294px;width:330px;border:3px solid #fff;box-shadow:0 0 0 2px #0a3068,0 4px 10px rgba(6,32,72,.18);
  overflow:hidden;background:#dce9f8;position:relative;}
.lead-photo img{width:100%;height:100%;object-fit:cover;object-position:center 22%;display:block;}
.lead-caption{background:linear-gradient(180deg,#d21a33,#a70d22);color:#fff;font-family:'Naskh',serif;font-size:13.5px;font-weight:700;
  line-height:1.35;padding:4px 8px 5px;border:2px solid #0a3068;border-top:0;display:flex;justify-content:space-between;gap:8px;}
.lead-caption .cap{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:245px;}
.lead-caption .font{color:#ffe3a3;white-space:nowrap;font-size:12px;}
.lead-text{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;padding-top:3px;}
.lead-kicker{display:flex;align-items:center;gap:9px;font-family:'Naskh',serif;font-size:14px;font-weight:700;color:#b00d24;margin-bottom:1px;}
.lead-kicker .k-line{height:2px;flex:1;background:linear-gradient(90deg,#9fb4cf,rgba(159,180,207,.08));}
.lead-kicker .k-src{color:#49627f;font-size:12.5px;font-weight:600;letter-spacing:.3px;white-space:nowrap;}
.lead-title{font-family:'Nastaliq',serif;font-weight:700;font-size:41px;line-height:1.62;color:#c8102e;
  display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;
  text-shadow:0 1px 0 rgba(255,255,255,.6);margin:0;padding:4px 0 10px;text-wrap:balance;}
.lead-deck{font-family:'Naskh',serif;font-weight:700;font-size:22px;line-height:1.56;color:#0a2f68;margin-top:-2px;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;padding-bottom:3px;text-wrap:pretty;}
.lead-body{font-family:'Naskh',serif;font-weight:500;font-size:18px;line-height:1.62;color:#202020;margin-top:4px;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;padding-bottom:2px;text-wrap:pretty;}

/* ================= SECTION BAR ================= */
.section-bar{height:60px;margin:6px 12px 0;position:relative;display:flex;align-items:center;justify-content:center;gap:16px;
  direction:rtl;border:2px solid #0a3068;background:linear-gradient(180deg,#0d4c9a 0%,#072e65 55%,#051f47 100%);
  color:#fff;overflow:hidden;}
.section-bar:before{content:'';position:absolute;inset:0;background:
  repeating-linear-gradient(115deg,transparent 0 40px,rgba(130,197,255,.08) 40px 42px);}
.section-bar .diamond{position:relative;z-index:1;width:8px;height:8px;background:#efcb70;transform:rotate(45deg);box-shadow:0 0 0 2px rgba(239,203,112,.18);}
.section-bar .title{position:relative;z-index:1;font-family:'Nastaliq',serif;font-weight:700;font-size:26px;line-height:1.5;color:#fff;padding:2px 0 4px;}
.section-bar .divider{position:relative;z-index:1;font-family:'Naskh',serif;font-size:23px;color:#e7c873;}
.section-bar .date{position:relative;z-index:1;font-family:'Naskh',serif;font-weight:700;font-size:19px;color:#ffe6a6;}

/* ================= GRID ================= */
.grid-wrap{padding:0 12px 10px;background:#fff;}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:1px;background:#bfd0e4;border:2px solid #0a3068;border-top:0;}
.cell{height:210px;background:#fff;display:flex;gap:12px;padding:12px 12px 10px;direction:rtl;overflow:hidden;position:relative;}
.cell-media{flex:0 0 152px;width:152px;height:146px;align-self:center;border:3px solid #fff;box-shadow:0 0 0 1.5px #8ea9c9,0 3px 7px rgba(8,36,80,.14);
  overflow:hidden;background:#dce9f8;}
.cell-media img{width:100%;height:100%;object-fit:cover;object-position:center;display:block;}
.cell-text{flex:1;min-width:0;display:flex;flex-direction:column;padding-top:2px;}
.cell-title{font-family:'Nastaliq',serif;font-weight:700;font-size:26px;line-height:1.72;color:#151515;margin:0 6px 0 0;
  display:-webkit-box;-webkit-line-clamp:5;-webkit-box-orient:vertical;overflow:hidden;padding:4px 0 7px;text-wrap:pretty;}
.cell-date{margin-top:auto;font-family:'Naskh',serif;font-size:15px;font-weight:600;color:#303030;letter-spacing:.2px;padding-top:2px;}
/* Text-only story: no thumbnail, headline takes the full cell width. */
.cell.no-media{padding:14px 16px 10px;}
.cell.no-media .cell-media{display:none;}
.cell.no-media .cell-title{font-size:28px;line-height:1.8;-webkit-line-clamp:6;padding:2px 0 6px;}
.cell.no-media::after{content:'';position:absolute;inset:8px;border:1px solid #e6edf6;pointer-events:none;}

/* Placeholder segment */
.ph{width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px;
  background:linear-gradient(145deg,#0b3c7d 0%,#06224c 55%,#0b3c7d 100%);color:#fff;position:relative;overflow:hidden;}
.ph:before{content:'';position:absolute;inset:0;background:repeating-linear-gradient(115deg,transparent 0 22px,rgba(137,199,255,.08) 22px 24px);}
.ph svg{position:relative;z-index:1;opacity:.95;}
.ph b{position:relative;z-index:1;font-family:'Nastaliq',serif;font-size:20px;font-weight:700;line-height:1.6;}
.ph span{position:relative;z-index:1;font-family:'Naskh',serif;font-size:11px;letter-spacing:2px;color:#bcd9fb;}

/* ================= FOOTER ================= */
.footer{height:90px;direction:ltr;display:flex;align-items:center;justify-content:space-between;gap:14px;padding:0 24px;
  background:linear-gradient(100deg,#031a3b 0%,#083a79 38%,#0b4a94 55%,#06295a 100%);
  border-top:3px solid #d9bd6a;position:relative;overflow:hidden;}
.footer:before{content:'';position:absolute;inset:0;background:
  radial-gradient(circle at 20% 120%,rgba(90,170,255,.3),transparent 45%),
  repeating-linear-gradient(115deg,transparent 0 58px,rgba(130,197,255,.06) 58px 60px);}
.footer .fb{position:relative;z-index:1;display:flex;align-items:center;gap:10px;color:#fff;direction:ltr;}
.footer .fb-icon{width:42px;height:42px;border-radius:50%;background:#1877f2;border:2px solid rgba(255,255,255,.65);
  display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,.3);flex:0 0 42px;}
.footer .fb-name{font-family:'Naskh',serif;font-size:17px;font-weight:700;letter-spacing:.1px;}
.footer .tag{position:relative;z-index:1;flex:1;text-align:center;direction:rtl;color:#fff;font-family:'Nastaliq',serif;
  font-size:23px;font-weight:700;line-height:1.65;text-shadow:0 2px 4px rgba(0,0,0,.35);white-space:nowrap;padding-bottom:3px;}
.footer .tag .star{color:#e7c873;font-family:'Naskh',serif;font-size:16px;margin:0 9px;vertical-align:middle;}
.footer .logo{position:relative;z-index:1;background:linear-gradient(135deg,#ec2a42 0%,#c8102e 55%,#93081c 100%);
  padding:7px 27px 14px;transform:skewX(-8deg);border:1.5px solid rgba(255,255,255,.55);
  box-shadow:0 4px 12px rgba(0,0,0,.32);}
.footer .logo span{display:block;transform:skewX(8deg);font-family:'Nastaliq',serif;font-weight:700;font-size:27px;line-height:1.35;color:#fff;white-space:nowrap;}

/* ================= FILLER TILE ================= */
.filler{height:210px;background:linear-gradient(140deg,#082b5e,#0b4b96 58%,#06254f);display:flex;align-items:center;justify-content:center;
  gap:18px;direction:rtl;position:relative;overflow:hidden;color:#fff;padding:16px 24px;}
.filler:before{content:'';position:absolute;inset:0;background:
  radial-gradient(circle at 25% 20%,rgba(88,175,255,.22),transparent 40%),
  repeating-linear-gradient(115deg,transparent 0 46px,rgba(137,199,255,.06) 46px 48px);}
.filler .f-globe{position:relative;z-index:1;flex:0 0 100px;}
.filler .f-text{position:relative;z-index:1;}
.filler .f-brand{font-family:'Nastaliq',serif;font-size:31px;font-weight:700;line-height:1.5;color:#fff;}
.filler .f-en{font-family:'Anton',Impact,sans-serif;font-size:16px;letter-spacing:2.5px;color:#f4cf7d;margin-top:2px;}
.filler .f-tag{font-family:'Naskh',serif;font-size:15px;color:#cfe5ff;margin-top:4px;}
</style>
</head>
<body>
<div class="page">

  <header class="masthead">
    <div class="streak s1"></div><div class="streak s2"></div><div class="streak s3"></div>
    <div class="brand-row">
      <div class="globe-wrap">${globeSvg(112)}</div>
      <div class="en-banner"><span>${escapeHtml(brandEn)}</span></div>
      <div class="ur-brand">
        <div class="mast">${escapeHtml(brandUr)}</div>
        <div class="under"><b></b><span>روزنامہ — سچائی اور اعتماد کے ساتھ</span></div>
      </div>
    </div>
    <div class="date-bar">
      <span>روزنامہ</span><i class="sep">|</i>
      <span>سال: ${escapeHtml(year)}</span><i class="sep">|</i>
      <span>شمارہ: ${escapeHtml(issue)}</span><i class="sep">|</i>
      <strong>${escapeHtml(date)}</strong>
      ${pageLabel}
    </div>
  </header>

  ${lead ? `
  <section class="lead-wrap">
    <article class="lead" data-item-id="${escapeHtml(lead.id || '')}">
      <figure class="lead-media">
        <div class="lead-photo" data-item-id="${escapeHtml(lead.id || '')}" data-segment="lead">${imgOrPlaceholder(lead.imageData || lead.image, lead.title, lead.id)}</div>
        <figcaption class="lead-caption">
          <span class="cap">تصویر: ${escapeHtml(leadCaption)}</span>
          <span class="font">فونٹ: فائل</span>
        </figcaption>
      </figure>
      <div class="lead-text">
        <div class="lead-kicker">
          <span>مثبت میڈیا نیوز</span><span class="k-line"></span>
          <span class="k-src">${escapeHtml(kickerSource)}</span>
        </div>
        <h1 class="lead-title">${escapeHtml(lead.title)}</h1>
        ${leadParts.deck ? `<div class="lead-deck">${escapeHtml(leadParts.deck)}</div>` : ''}
        ${leadParts.body ? `<div class="lead-body">${escapeHtml(leadParts.body)}</div>` : ''}
      </div>
    </article>
  </section>` : ''}

  ${(grid.length || lead) ? `
  <div class="section-bar">
    <span class="diamond"></span>
    <span class="title">${lead ? 'آج کی دیگر خبریں' : 'مزید خبریں'}</span>
    <span class="divider">|</span>
    <span class="date">${escapeHtml(date)}</span>
    <span class="diamond"></span>
  </div>

  <div class="grid-wrap">
    <section class="grid">
      ${grid.map((item) => {
        const hasMedia = Boolean(item.imageData || item.image);
        return `
      <article class="cell${hasMedia ? '' : ' no-media'}" data-item-id="${escapeHtml(item.id || '')}">
        <div class="cell-text">
          <h2 class="cell-title">${escapeHtml(item.title)}</h2>
          <div class="cell-date">${escapeHtml(date)}</div>
        </div>
        ${hasMedia ? `<div class="cell-media" data-item-id="${escapeHtml(item.id || '')}" data-segment="grid">${imgOrPlaceholder(item.imageData || item.image, item.title, item.id)}</div>` : ''}
      </article>`;
      }).join('')}
      ${filler ? `
      <article class="filler">
        <div class="f-globe">${globeSvg(92)}</div>
        <div class="f-text">
          <div class="f-brand">${escapeHtml(brandUr)}</div>
          <div class="f-en">${escapeHtml(brandEn)}</div>
          <div class="f-tag">${escapeHtml(tagline)}</div>
        </div>
      </article>` : ''}
    </section>
  </div>` : ''}

  <footer class="footer">
    <div class="fb">
      <span class="fb-icon">${facebookSvg()}</span>
      <span class="fb-name">${escapeHtml(facebook)}</span>
    </div>
    <div class="tag"><span class="star">✦</span>${escapeHtml(tagline)}<span class="star">✦</span></div>
    <div class="logo"><span>مثبت میڈیا</span></div>
  </footer>

</div>
<script>
(function () {
  var LEAD_MAX = 41, LEAD_MIN = 20, CELL_MAX = 26, CELL_MIN = 16;
  function px(el, prop) { return parseFloat(getComputedStyle(el)[prop]) || 0; }
  function fitOne(el, max, min) {
    var box = el.parentElement;
    var available;
    if (el.classList.contains('lead-title')) {
      var others = 0;
      Array.prototype.forEach.call(box.children, function (child) {
        if (child === el) return;
        others += child.offsetHeight + px(child, 'marginTop') + px(child, 'marginBottom');
      });
      available = box.clientHeight - others - 4;
    } else {
      var date = box.querySelector('.cell-date');
      available = box.clientHeight - (date ? date.offsetHeight : 0) - 6;
    }
    if (available < 36) return;
    var size = max;
    el.style.fontSize = size + 'px';
    while (size > min) {
      var limit = Math.min(el.clientHeight, available) + 12;
      if (el.clientHeight <= available + 2 && el.scrollHeight <= limit && el.scrollWidth <= el.clientWidth + 1) break;
      size -= 1;
      el.style.fontSize = size + 'px';
    }
  }
  function fitAll() {
    document.querySelectorAll('.lead-title').forEach(function (el) { fitOne(el, LEAD_MAX, LEAD_MIN); });
    document.querySelectorAll('.cell-title').forEach(function (el) { fitOne(el, CELL_MAX, CELL_MIN); });
    window.__bulletinFitDone = true;
  }
  function start() {
    var loads = [];
    if (document.fonts) {
      ['700 41px Nastaliq', '700 26px Nastaliq', '700 20px Nastaliq', '700 16px Nastaliq'].forEach(function (font) {
        try { loads.push(document.fonts.load(font)); } catch (error) { /* ignore */ }
      });
      Promise.all(loads).then(function () {
        return document.fonts.ready;
      }).then(function () {
        requestAnimationFrame(function () { requestAnimationFrame(fitAll); });
      });
    } else {
      fitAll();
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
  window.addEventListener('load', start);
  window.__fitBulletinTitles = fitAll;
  var timer = null;
  document.addEventListener('input', function (event) {
    var target = event.target;
    if (target && target.classList && (target.classList.contains('lead-title') || target.classList.contains('cell-title'))) {
      clearTimeout(timer);
      timer = setTimeout(fitAll, 300);
    }
  }, true);
})();
</script>
</body>
</html>`;
}

function prepareOptions(options = {}) {
  return {
    date: cleanText(options.date) || formatUrduDate(new Date()),
    issue: cleanText(options.issue) || '1847',
    year: cleanText(options.year) || '12',
    brandUrdu: cleanText(options.brandUrdu) || 'مثبت میڈیا نیوز',
    brandEnglish: cleanText(options.brandEnglish) || 'MASBAT MEDIA NEWS',
    facebook: cleanText(options.facebook) || 'facebook.com/Masbatmedia',
    tagline: cleanText(options.tagline) || 'خبریں وہ، جو آپ تک پہنچیں!',
    leadId: options.leadId || ''
  };
}

function buildPages(items, options) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('At least one news item is required.');
  const clean = items
    .filter((i) => i && cleanText(i.title))
    .map((i) => ({
      ...i,
      title: normalizeUrdu(i.title),
      summary: normalizeUrdu(i.summary || i.content || ''),
      image: cleanText(i.image),
      source: cleanText(i.source),
      sourceName: cleanText(i.sourceName),
      caption: normalizeUrdu(i.caption)
    }));
  if (!clean.length) throw new Error('None of the news items has a title.');

  let lead = null;
  let rest = clean;
  if (options.leadId !== 'none') {
    const match = options.leadId && clean.find((i) => i.id === options.leadId);
    lead = match || clean[0];
    rest = clean.filter((i) => i !== lead);
  }

  const pages = [];
  if (lead) {
    pages.push({ lead, gridItems: rest.slice(0, 10) });
    rest = rest.slice(10);
  }
  while (rest.length) {
    pages.push({ lead: null, gridItems: rest.slice(0, 10) });
    rest = rest.slice(10);
  }
  return pages;
}

async function renderHtmlToPng(browser, html, filePath, width = 1240) {
  const page = await browser.newPage();
  try {
    await page.setViewport({ width, height: 2200, deviceScaleFactor: 2 });
    await page.setContent(html, { waitUntil: 'load', timeout: 60000 });
    await page.evaluate(async () => {
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
      if (!window.__bulletinFitDone) {
        await new Promise((resolve) => {
          let tries = 0;
          const tick = () => {
            if (window.__bulletinFitDone || tries++ > 40) resolve();
            else setTimeout(tick, 25);
          };
          tick();
        });
      }
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    const element = await page.$('.page');
    if (!element) throw new Error('Bulletin page element was not rendered.');
    const box = await element.boundingBox();
    await page.screenshot({
      path: filePath,
      type: 'png',
      clip: {
        x: Math.floor(box.x),
        y: Math.floor(box.y),
        width: Math.ceil(box.width),
        height: Math.ceil(box.height)
      },
      captureBeyondViewport: true
    });
    return { width: Math.round(box.width), height: Math.round(box.height) };
  } finally {
    await page.close().catch(() => {});
  }
}

function buildPreview(items, options = {}) {
  const opts = prepareOptions(options);
  const pages = buildPages(items, opts);
  if (pages.length > 6) throw new Error('A maximum of 6 bulletin pages can be generated at once.');
  const baseUrl = cleanText(options.baseUrl);
  return {
    options: opts,
    pageCount: pages.length,
    pages: pages.map((page, index) => ({
      page: index + 1,
      totalPages: pages.length,
      leadId: page.lead ? page.lead.id : null,
      itemIds: page.gridItems.map((item) => item.id),
      width: 1200,
      html: buildPageHtml({
        pageIndex: index,
        totalPages: pages.length,
        lead: page.lead,
        gridItems: page.gridItems,
        options: { ...opts, fontMode: 'link', baseUrl }
      })
    }))
  };
}

async function exportHtmlPages(pageHtmls, options = {}) {
  if (!Array.isArray(pageHtmls) || pageHtmls.length === 0) {
    throw new Error('No edited bulletin pages were supplied.');
  }
  const baseUrl = cleanText(options.baseUrl);
  const allowedOrigin = baseUrl ? new URL(baseUrl).origin : '';
  const browser = await getBrowser();
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const results = [];

  for (let index = 0; index < pageHtmls.length; index += 1) {
    const entry = pageHtmls[index];
    let html = String((entry && entry.html) || '');
    if (!html || html.length < 100) throw new Error(`Page ${index + 1} has no editable HTML.`);
    if (html.length > 22_000_000) throw new Error(`Page ${index + 1} is too large.`);
    html = html.replace(/<script[\s\S]*?<\/script>/gi, '');
    if (baseUrl && !/<base\s/i.test(html)) {
      html = html.replace(/<head[^>]*>/i, `$&<base href="${baseUrl.replace(/\/+$/, '')}/">`);
    }

    const page = await browser.newPage();
    try {
      await page.setJavaScriptEnabled(false);
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        const url = request.url();
        if (url.startsWith('data:') || url.startsWith('blob:') || url === 'about:blank') {
          request.continue();
          return;
        }
        try {
          const parsed = new URL(url);
          if (allowedOrigin && parsed.origin === allowedOrigin && parsed.pathname.startsWith('/fonts/')) {
            request.continue();
            return;
          }
        } catch { /* fall through */ }
        request.abort();
      });
      await page.setViewport({ width: 1240, height: 2200, deviceScaleFactor: 2 });
      await page.setContent(html, { waitUntil: 'load', timeout: 60000 });
      await page.evaluate(async () => {
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const element = await page.$('.page');
      if (!element) throw new Error(`Page ${index + 1} does not contain a bulletin layout.`);
      const box = await element.boundingBox();
      if (!box || !box.width || !box.height) throw new Error(`Page ${index + 1} could not be measured.`);
      const fileName = `edited-${stamp}-${index + 1}.png`;
      await page.screenshot({
        path: path.join(OUTPUT_DIR, fileName),
        type: 'png',
        clip: {
          x: Math.floor(box.x),
          y: Math.floor(box.y),
          width: Math.ceil(box.width),
          height: Math.ceil(box.height)
        },
        captureBeyondViewport: true
      });
      results.push({
        page: index + 1,
        totalPages: pageHtmls.length,
        image: `/output/${fileName}`,
        width: Math.round(box.width),
        height: Math.round(box.height)
      });
    } finally {
      await page.close().catch(() => {});
    }
  }

  return { pages: results, pageCount: results.length };
}

async function renderBulletin(items, options = {}) {
  const opts = prepareOptions(options);
  const pages = buildPages(items, opts);
  if (pages.length > 6) throw new Error('A maximum of 6 bulletin pages can be generated at once.');
  const browser = await getBrowser();
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const results = [];

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    const html = buildPageHtml({
      pageIndex: i,
      totalPages: pages.length,
      lead: page.lead,
      gridItems: page.gridItems,
      options: opts
    });
    const fileName = `bulletin-${stamp}-${i + 1}.png`;
    const filePath = path.join(OUTPUT_DIR, fileName);
    const size = await renderHtmlToPng(browser, html, filePath);
    results.push({
      page: i + 1,
      totalPages: pages.length,
      image: `/output/${fileName}`,
      filePath,
      width: size.width,
      height: size.height,
      leadId: page.lead ? page.lead.id : null,
      itemIds: page.gridItems.map((item) => item.id)
    });
  }

  return { pages: results, options: opts, pageCount: pages.length };
}

module.exports = {
  renderBulletin,
  buildPreview,
  exportHtmlPages,
  buildPageHtml,
  prepareOptions,
  buildPages,
  getBrowser,
  closeBrowser
};
