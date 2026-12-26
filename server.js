const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const cloudscraper = require('cloudscraper');
const cors = require('cors');

const app = express();
app.use(cors());

const BASE_URL = 'https://wow-drama.com';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

// ---------------- Memory Cache ----------------
const cache = new Map();
const CACHE_TTL = 5 * 60 * 1000;

function getCache(key) {
  const item = cache.get(key);
  if (!item) return null;
  if (Date.now() > item.expires) { cache.delete(key); return null; }
  return item.data;
}
function setCache(key, data, ttl = CACHE_TTL) {
  cache.set(key, { data, expires: Date.now() + ttl });
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of cache.entries()) {
    if (now > v.expires) cache.delete(k);
  }
}, 10 * 60 * 1000);

app.use('/api/catalog', (req, res, next) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  next();
});
app.use('/api/meta', (req, res, next) => {
  res.setHeader('Cache-Control', 'public, max-age=600');
  next();
});

// ---------------- Cookie & HTTP ----------------
let cookieJar = '';

function saveCookies(setCookie) {
  if (!setCookie) return;
  const arr = Array.isArray(setCookie) ? setCookie : [setCookie];
  const map = new Map();
  cookieJar.split('; ').filter(Boolean).forEach(c => {
    const i = c.indexOf('=');
    if (i > 0) map.set(c.slice(0, i), c.slice(i + 1));
  });
  arr.forEach(c => {
    const part = c.split(';')[0];
    const i = part.indexOf('=');
    if (i > 0) map.set(part.slice(0, i), part.slice(i + 1));
  });
  cookieJar = Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

async function fetchHtml(url, referer = BASE_URL + '/') {
  const headers = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
    'Referer': referer,
    'Cookie': cookieJar
  };

  try {
    const res = await axios.get(url, { headers, timeout: 15000, maxRedirects: 5, validateStatus: () => true });
    saveCookies(res.headers && res.headers['set-cookie']);
    const html = typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
    if (html.length > 10000 && (html.includes('miru-ep') || html.includes('movie') || html.includes('episode') || html.includes('list-movie'))) {
      return html;
    }
  } catch (_) {}

  try {
    const res = await cloudscraper({
      uri: url, method: 'GET', headers, timeout: 30000, resolveWithFullResponse: true
    });
    saveCookies(res.headers && res.headers['set-cookie']);
    return res.body || res;
  } catch (e) {
    try {
      const res = await axios.get(url, { headers, timeout: 20000, maxRedirects: 5, validateStatus: () => true });
      return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
    } catch (e2) {
      throw new Error('fetchHtml failed: ' + e2.message);
    }
  }
}

async function postAjax(url, bodyObj, referer) {
  const body = new URLSearchParams(bodyObj).toString();
  const headers = {
    'User-Agent': UA, 'Referer': referer, 'Origin': BASE_URL,
    'X-Requested-With': 'XMLHttpRequest',
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    'Accept': '*/*', 'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
    'Cookie': cookieJar
  };
  try {
    const res = await axios.post(url, body, { headers, timeout: 25000 });
    saveCookies(res.headers && res.headers['set-cookie']);
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
  } catch (e) {
    const res = await cloudscraper({ uri: url, method: 'POST', body, headers, timeout: 25000 });
    return typeof res === 'string' ? res : JSON.stringify(res);
  }
}

// ---------------- Extractors ----------------
function extractNonce(html) {
  if (!html) return '';
  const pats = [
    /miruNonce\s*=\s*["']([^"']+)["']/,
    /"miruNonce"\s*:\s*"([^"]+)"/,
    /miru_nonce\s*[:=]\s*["']([^"']+)["']/,
    /nonce["']?\s*[:=]\s*["']([a-f0-9]{8,})["']/i,
    /data-nonce=["']([^"']+)["']/
  ];
  for (const p of pats) {
    const m = html.match(p);
    if (m && m[1]) return m[1];
  }
  return '';
}

function cleanText(t) {
  return (t || '').replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
}

function findM3u8(text) {
  const s = cleanText(text);
  const pats = [
    /(https?:\/\/getplay-cdn\.com\/api\/stream\/[A-Za-z0-9_-]+\/index\.m3u8)/i,
    /(https?:\/\/[a-z0-9.-]*ok-(?:720|hd)\.com\/api\/stream\/[^\s"'<>]+?\.m3u8(?:\?[^\s"'<>]*)?)/i,
    /(https?:\/\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?)/i
  ];
  for (const p of pats) {
    const m = s.match(p);
    if (m && m[1]) return m[1];
  }
  return '';
}

function findEmbedUrl(raw) {
  const s = cleanText(raw);
  const m1 = s.match(/"url"\s*:\s*"(https?:[^"]+)"/i);
  if (m1 && m1[1]) return m1[1];
  const m2 = s.match(/(https?:\/\/(?:[a-z0-9.-]+)?(?:getplay-cdn|ok-hd|ok-720)\.com\/(?:embed|play)\/[A-Za-z0-9_-]+)/i);
  if (m2 && m2[1]) return m2[1];
  const m3 = s.match(/<iframe[^>]+src=["']([^"']+)["']/i);
  if (m3 && m3[1]) return m3[1];
  return '';
}

// ---------------- Web UI ----------------
app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>WowDrama TV</title>
<link rel="preconnect" href="https://wow-drama.com" crossorigin>
<link rel="dns-prefetch" href="https://wow-drama.com">
<style>
  *{box-sizing:border-box}
  html,body{margin:0;padding:0}
  body{background:#0f0f12;color:#eee;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:14px;outline:none;overflow-x:hidden}

  /* 🔧 FIX: header row — HOME + ประวัติ + brand + search อยู่บรรทัดเดียว */
  h1{
    font-size:22px;
    margin:6px 0 14px;
    display:flex;
    align-items:center;
    gap:10px;
    flex-wrap:wrap;
  }
  h1 .brand{ font-weight:700; }

  .top-btn{background:#6c5ce7;color:#fff;border:2px solid transparent;padding:8px 16px;border-radius:8px;font-weight:700;cursor:pointer;font-size:14px}
  .top-btn:focus{outline:none;border-color:#fff;box-shadow:0 0 0 4px rgba(108,92,231,.6);transform:scale(1.06)}
  .hist-btn{background:#e84393 !important}
  .hist-btn:focus{box-shadow:0 0 0 4px rgba(232,67,147,.6) !important}

  /* 🔧 FIX: search อยู่ใน h1 และดันไปขวาสุด */
  h1 .search{
    margin-left:auto;
    display:flex;
    gap:8px;
    margin-bottom:0;
  }
  h1 .search input{
    width:220px;
    padding:10px;
    border-radius:8px;
    border:2px solid #333;
    background:#1a1a1f;
    color:#fff;
    font-size:14px;
  }
  h1 .search input:focus{outline:none;border-color:#6c5ce7}
  h1 .search button{
    padding:10px 14px;
    border-radius:8px;
    border:2px solid transparent;
    background:#6c5ce7;
    color:#fff;
    font-weight:600;
    cursor:pointer;
  }
  h1 .search button:focus{outline:none;border-color:#fff}

  /* 🔧 FIX: มือถือ — search ตกบรรทัดใหม่เต็มความกว้าง */
  @media (max-width:600px){
    h1 .search{ margin-left:0; width:100%; }
    h1 .search input{ width:auto; flex:1; }
  }

  #catTabs{display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap}
  .cat-tab{background:#2a2a33;color:#eee;border:2px solid transparent;padding:8px 14px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer}
  .cat-tab:focus{outline:none;border-color:#fff;background:#3b3b46;transform:scale(1.05)}
  .cat-tab.active{background:#6c5ce7;color:#fff}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:12px}
  .card{background:#1b1b20;border-radius:10px;overflow:hidden;cursor:pointer;border:3px solid transparent;transition:transform .15s,border-color .15s}
  .card:focus{outline:none;border-color:#6c5ce7;transform:scale(1.05);box-shadow:0 0 0 4px rgba(108,92,231,.4);z-index:1}
  .card .poster{width:100%;aspect-ratio:2/3;background:#26262e;display:flex;align-items:center;justify-content:center;color:#555;font-size:12px;position:relative;overflow:hidden}
  .card img{width:100%;height:100%;object-fit:cover;display:block}
  .card .t{padding:8px;font-size:13px;line-height:1.3}
  .card .lang-badge{position:absolute;top:6px;right:6px;padding:3px 8px;border-radius:6px;font-size:11px;font-weight:700;color:#fff;z-index:2;box-shadow:0 2px 6px rgba(0,0,0,.4)}
  .card .lang-badge.dub{background:#1e88e5}
  .card .lang-badge.sub{background:#10b981}
  .card .status-badge{position:absolute;top:6px;left:6px;padding:3px 8px;border-radius:6px;font-size:11px;font-weight:700;color:#fff;z-index:2;box-shadow:0 2px 6px rgba(0,0,0,.4)}
  .card .status-badge.finished{background:#e53935}
  .card .status-badge.ongoing{background:#f39c12}
  #player{position:fixed;inset:0;background:#000;display:none;flex-direction:column;z-index:999}
  #videoWrap{flex:1;background:#000;position:relative;display:flex;align-items:center;justify-content:center}
  #video{width:100%;height:100%;background:#000;outline:none;object-fit:contain}

  /* 🔧 FIX: ซ่อน native media controls ของ <video> ทุกแพลตฟอร์ม */
  video::-webkit-media-controls{ display:none !important; }
  video::-webkit-media-controls-enclosure{ display:none !important; }
  video::-webkit-media-controls-panel{ display:none !important; }
  video::-webkit-media-controls-start-playback-button{ display:none !important; }

  #floatingBar{position:absolute;top:14px;left:14px;right:14px;display:flex;justify-content:space-between;align-items:center;gap:10px;z-index:30;pointer-events:none}
  /* 🔧 FIX: ลบ #tvControls ออกจาก selector ที่ซ่อนตอน fullscreen */
  body.is-fullscreen #floatingBar, body.is-fullscreen #status { display:none !important; }
  #floatingBar button{pointer-events:auto;background:rgba(0,0,0,.75);color:#fff;border:2px solid transparent;padding:10px 16px;border-radius:10px;font-size:14px;font-weight:700;cursor:pointer;backdrop-filter:blur(6px)}
  #floatingBar button:focus{outline:none;border-color:#fff;background:#6c5ce7;box-shadow:0 0 0 4px rgba(108,92,231,.6);transform:scale(1.08)}
  #btnBackEp{background:rgba(52,152,219,.85) !important}
  #btnHomePlay{background:rgba(108,92,231,.9) !important}
  .pTitle{color:#fff;font-size:14px;font-weight:600;background:rgba(0,0,0,.65);padding:8px 14px;border-radius:10px;max-width:60%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;pointer-events:none}
  #status{position:absolute;top:70px;left:14px;background:rgba(0,0,0,.85);padding:10px 14px;border-radius:8px;font-size:13px;display:none;max-width:85%;z-index:20}
  #bottomPanel{background:#111;border-top:1px solid #222;max-height:34vh;overflow-y:auto}
  #eps{display:flex;flex-wrap:wrap;gap:8px;padding:10px 14px}
  #eps button{background:#2a2a33;color:#eee;border:2px solid transparent;padding:10px 16px;border-radius:6px;font-size:13px;cursor:pointer;font-weight:500}
  #eps button:focus{outline:none;border-color:#fff;box-shadow:0 0 0 3px rgba(108,92,231,.6);background:#3b3b46;transform:scale(1.05)}
  #eps button.active{background:#6c5ce7;color:#fff;font-weight:700}
  #tvControls{display:none;position:absolute;bottom:14px;left:50%;transform:translateX(-50%);background:rgba(0,0,0,.85);padding:8px 14px;border-radius:10px;gap:8px;z-index:25;align-items:center}
  #tvControls button{background:#2a2a33;color:#fff;border:2px solid transparent;padding:8px 14px;border-radius:8px;font-size:15px;cursor:pointer}
  #tvControls button:focus{outline:none;border-color:#fff;background:#6c5ce7;transform:scale(1.1)}

  /* 🔧 FIX: แสดง #tvControls ตอน fullscreen */
  body.is-fullscreen #tvControls{
    display:flex !important;
    bottom:24px;
    background:rgba(0,0,0,.75);
    opacity:.85;
    transition:opacity .3s;
  }
  body.is-fullscreen #tvControls:focus-within{ opacity:1; }

  #loadMoreBtn{grid-column:1/-1;padding:12px;border-radius:8px;border:2px solid transparent;background:#6c5ce7;color:#fff;font-size:14px;font-weight:600;margin-top:10px;cursor:pointer}
  #loadMoreBtn:focus{outline:none;border-color:#fff;box-shadow:0 0 0 3px rgba(108,92,231,.5)}
  #historyModal{position:fixed;inset:0;background:rgba(0,0,0,.9);display:none;z-index:2000;flex-direction:column;padding:14px;overflow-y:auto}
  .hist-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;gap:10px;flex-wrap:wrap}
  .hist-head h2{margin:0;font-size:20px}
  .hist-head button{background:#2a2a33;color:#fff;border:2px solid transparent;padding:8px 14px;border-radius:8px;cursor:pointer;font-weight:600}
  .hist-head button:focus{outline:none;border-color:#fff;background:#6c5ce7}
  .hist-head .clear-all{background:#e74c3c}
  .hist-list{display:flex;flex-direction:column;gap:10px}
  .hist-item{background:#1b1b20;border:2px solid transparent;border-radius:10px;padding:10px;display:flex;gap:12px;align-items:center;cursor:pointer}
  .hist-item:focus{outline:none;border-color:#e84393;box-shadow:0 0 0 4px rgba(232,67,147,.4);transform:scale(1.02)}
  .hist-item img{width:60px;height:80px;object-fit:cover;border-radius:6px;flex-shrink:0}
  .hist-info{flex:1;min-width:0}
  .hist-info h3{margin:0 0 4px;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .hist-meta{font-size:12px;color:#aaa;display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px}
  .hist-badge{background:#e84393;color:#fff;padding:2px 8px;border-radius:6px;font-size:11px;font-weight:700}
  .hist-prog{height:4px;background:#333;border-radius:2px;overflow:hidden}
  .hist-prog > div{height:100%;background:linear-gradient(90deg,#e84393,#ff6b9d)}
  .hist-empty{text-align:center;color:#777;padding:40px 20px;font-size:14px}

  /* ============ Auto Fullscreen Layout ============ */
  body.is-fullscreen #videoWrap{position:fixed;inset:0;z-index:9999}
  body.is-fullscreen #video{width:100vw;height:100vh;object-fit:contain}
  body.is-fullscreen #bottomPanel{display:none !important}
  body.is-fullscreen{padding:0;overflow:hidden}

  /* 🔧 FIX: โหมดกลับไปเลือกตอน (in-ep-select) — video 40% + EP 60% */
  body.in-ep-select #videoWrap{ flex: 0 0 40%; height: 40vh; position: static; }
  body.in-ep-select #video{ width:100%; height:100%; }
  body.in-ep-select #bottomPanel{ max-height: 60vh; flex: 1; display:block !important; }
</style>
<script src="https://cdn.jsdelivr.net/npm/hls.js@1.5.17"></script>
</head>
<body>
<h1>
  <button class="top-btn" onclick="goHome()" tabindex="0">🏠 HOME</button>
  <button class="top-btn hist-btn" onclick="openHistory()" tabindex="0">📜 ประวัติการดู</button>
  <span class="brand">WowDrama TV</span>
  <!-- 🔧 FIX: search ย้ายเข้ามาอยู่ใน h1 -->
  <div class="search">
    <input id="q" placeholder="ค้นหาซีรี่ย์..." tabindex="0" />
    <button onclick="doSearch()" tabindex="0">ค้นหา</button>
  </div>
</h1>
<div id="catTabs">
  <button class="cat-tab" data-cat="/category/the-series-all/" tabindex="0">ดูซีรี่ย์ออนไลน์</button>
  <button class="cat-tab" data-cat="/category/doo-free-24/" tabindex="0">ซีรี่ย์จีน</button>
  <button class="cat-tab" data-cat="/category/series-korea/" tabindex="0">ซีรี่ย์เกาหลี</button>
  <button class="cat-tab" data-cat="/category/japan-series/" tabindex="0">ซีรี่ย์ญี่ปุ่น</button>
  <button class="cat-tab" data-cat="/category/the-series-th/" tabindex="0">ซีรี่ย์ไทย</button>
</div>
<div id="grid" class="grid">กำลังโหลด...</div>

<div id="player">
  <div id="videoWrap">
    <div id="floatingBar">
      <button id="btnBackEp" tabindex="0">⬅ กลับไปเลือกตอน</button>
      <div class="pTitle" id="pTitle">กำลังเล่น</div>
      <button id="btnHomePlay" tabindex="0">🏠 HOME</button>
    </div>
    <!-- 🔧 FIX: เพิ่ม controlsList / disablePictureInPicture / disableRemotePlayback -->
    <video id="video" controls playsinline tabindex="0"
           controlsList="nodownload nofullscreen noremoteplayback"
           disablePictureInPicture
           disableRemotePlayback></video>
    <div id="status"></div>
    <div id="tvControls">
      <button id="btnRew" tabindex="0">⏪ 10s</button>
      <button id="btnPlay" tabindex="0">▶</button>
      <button id="btnFwd" tabindex="0">10s ⏩</button>
      <button id="btnFS" tabindex="0">⛶ เต็มจอ</button>
    </div>
  </div>
  <div id="bottomPanel">
    <div id="eps"></div>
  </div>
</div>

<div id="historyModal">
  <div class="hist-head">
    <h2>📜 ประวัติการดู</h2>
    <div style="display:flex;gap:8px">
      <button class="clear-all" onclick="clearHistory()" tabindex="0">🗑 ล้างประวัติ</button>
      <button onclick="closeHistory()" tabindex="0">✕ ปิด</button>
    </div>
  </div>
  <div id="historyList" class="hist-list"></div>
</div>

<script>
let currentSeriesSlug='', currentEpNum=1, currentSeriesName='', currentSeriesPoster='', currentTotalEps=0;
let currentRef='', hls=null;
let currentSearch='', currentPage=1, currentCat='/category/the-series-all/', loading=false;
let lastFocusedCard = null;

const grid=document.getElementById('grid'), player=document.getElementById('player'),
      video=document.getElementById('video'), epsBox=document.getElementById('eps'),
      statusBox=document.getElementById('status'),
      pTitle=document.getElementById('pTitle'), qInput=document.getElementById('q'),
      tvControls=document.getElementById('tvControls'),
      btnPlay=document.getElementById('btnPlay'), btnRew=document.getElementById('btnRew'),
      btnFwd=document.getElementById('btnFwd'), btnFS=document.getElementById('btnFS'),
      btnBackEp=document.getElementById('btnBackEp'), btnHomePlay=document.getElementById('btnHomePlay'),
      historyModal=document.getElementById('historyModal'), historyList=document.getElementById('historyList');

function showStatus(m){ if(!m){statusBox.style.display='none';return;} statusBox.textContent=m; statusBox.style.display='block'; }
function isTV(){ return /TV|Android TV|SmartTV|BRAVIA|Web0S/i.test(navigator.userAgent) || window.innerWidth > 1200; }

// 🔧 FIX: helper ซ่อน/แสดง native controls ของ <video>
function hideNativeControls(){ video.controls = false; }
function showNativeControls(){ video.controls = true; }

// ================= AUTO FULLSCREEN =================
async function autoFullscreen(){
  try {
    if(document.fullscreenElement) return;
    const el = document.documentElement;
    if(el.requestFullscreen){
      await el.requestFullscreen({ navigationUI: 'hide' }).catch(()=>{});
    }
    if(!document.fullscreenElement && video.webkitEnterFullscreen){
      video.webkitEnterFullscreen();
    }
    if(screen.orientation && screen.orientation.lock){
      screen.orientation.lock('landscape').catch(()=>{});
    }
    document.body.classList.add('is-fullscreen');
    hideNativeControls();   // 🔧 FIX: ซ่อน native controls หลังเข้า fullscreen
  } catch(_) {}
}

async function enterFullscreen(){ await autoFullscreen(); }

function exitFullscreen(){
  if(document.fullscreenElement) document.exitFullscreen().catch(()=>{});
  if(screen.orientation && screen.orientation.unlock) screen.orientation.unlock();
  document.body.classList.remove('is-fullscreen');
  showNativeControls();    // 🔧 FIX: คืน native controls เมื่อออก fullscreen
}
// ===================================================

const HIST_KEY = 'wowdrama_history_v1';
function getHistory(){ try { return JSON.parse(localStorage.getItem(HIST_KEY) || '[]'); } catch(_) { return []; } }
function saveHistory(list){ try { localStorage.setItem(HIST_KEY, JSON.stringify(list)); } catch(_) {} }
function recordHistory(slug, name, poster, epNum, totalEps){
  const list = getHistory();
  const idx = list.findIndex(h => h.slug === String(slug));
  const item = { slug: String(slug), name: name || slug, poster: poster || '', ep: epNum, total: totalEps || 0, time: Date.now() };
  if (idx >= 0) list.splice(idx, 1);
  list.unshift(item);
  if (list.length > 20) list.length = 20;
  saveHistory(list);
}
function formatTimeAgo(ts){
  const diff = Date.now() - ts;
  const min = Math.floor(diff/60000);
  if (min < 1) return 'เมื่อสักครู่';
  if (min < 60) return min + ' นาทีที่แล้ว';
  const hr = Math.floor(min/60);
  if (hr < 24) return hr + ' ชั่วโมงที่แล้ว';
  return Math.floor(hr/24) + ' วันที่แล้ว';
}
function openHistory(){
  const list = getHistory();
  historyList.innerHTML = '';
  if (!list.length){
    historyList.innerHTML = '<div class="hist-empty">ยังไม่มีประวัติการดู<br>กดเล่นตอนใดตอนหนึ่งเพื่อบันทึกอัตโนมัติ</div>';
  } else {
    list.forEach(h => {
      const pct = h.total > 0 ? Math.min(100, Math.round((h.ep / h.total) * 100)) : 0;
      const d = document.createElement('div');
      d.className = 'hist-item'; d.tabIndex = 0;
      const posterHtml = h.poster ? '<img src="'+h.poster+'" loading="lazy" decoding="async" onerror="this.style.display=\\'none\\'">' : '<div style="width:60px;height:80px;background:#333;border-radius:6px"></div>';
      d.innerHTML = posterHtml +
        '<div class="hist-info">' +
          '<h3>'+h.name+'</h3>' +
          '<div class="hist-meta">' +
            '<span class="hist-badge">ตอนที่ '+h.ep+'</span>' +
            (h.total ? '<span>ทั้งหมด '+h.total+' ตอน</span>' : '') +
            '<span>'+formatTimeAgo(h.time)+'</span>' +
          '</div>' +
          '<div class="hist-prog"><div style="width:'+pct+'%"></div></div>' +
        '</div>';
      d.onclick = ()=>{ closeHistory(); openMeta(h.slug, h.ep, h.name, h.poster); };
      d.onkeydown = (e)=>{ if(e.key==='Enter'){ e.preventDefault(); closeHistory(); openMeta(h.slug, h.ep, h.name, h.poster); } };
      historyList.appendChild(d);
    });
  }
  historyModal.style.display = 'flex';
}
function closeHistory(){ historyModal.style.display = 'none'; }
function clearHistory(){ if (confirm('ล้างประวัติการดูทั้งหมด?')){ saveHistory([]); openHistory(); } }

function loadCatalog(search, append=false){
  if(loading) return;
  loading=true;
  if(!append){ currentSearch=search||''; currentPage=1; grid.innerHTML='กำลังโหลด...'; }
  const params=new URLSearchParams();
  if(currentSearch) params.set('search', currentSearch);
  params.set('cat', currentCat);
  params.set('page', currentPage);
  fetch('/api/catalog?'+params.toString()).then(r=>r.json()).then(data=>{
    loading=false;
    if(!append) grid.innerHTML='';
    if(!append && (!data.metas||!data.metas.length)){
      grid.innerHTML='<div style="padding:20px;color:#888">ไม่พบรายการ</div>'; return;
    }
    (data.metas||[]).forEach((m, i)=>{
      const d=document.createElement('div'); d.className='card'; d.tabIndex=0;
      let badges = '';
      if (m.lang === 'dub') badges += '<span class="lang-badge dub">พากย์ไทย</span>';
      else if (m.lang === 'sub') badges += '<span class="lang-badge sub">ซับไทย</span>';
      if (m.status === 'finished') badges += '<span class="status-badge finished">จบแล้ว</span>';
      else if (m.status === 'ongoing') badges += '<span class="status-badge ongoing">กำลังฉาย</span>';
      const imgHtml=m.poster?'<img src="'+m.poster+'" loading="lazy" decoding="async" onerror="this.style.display=\\'none\\'">':'<div class="poster">ไม่มีปก</div>';
      d.innerHTML='<div class="poster">'+badges+imgHtml+'</div><div class="t">'+m.name+'</div>';
      d.onclick=()=>openMeta(m.slug, 1, m.name, m.poster);
      d.onkeydown=(e)=>{ if(e.key==='Enter'){ e.preventDefault(); openMeta(m.slug, 1, m.name, m.poster); } };
      grid.appendChild(d);
      if(append && i===0) d.focus();
    });
    let btn=document.getElementById('loadMoreBtn');
    if(btn) btn.remove();
    if(data.hasNext){
      btn=document.createElement('button'); btn.id='loadMoreBtn'; btn.textContent='โหลดเพิ่มเติม'; btn.tabIndex=0;
      btn.onclick=()=>{ currentPage+=1; loadCatalog(currentSearch, true); };
      grid.appendChild(btn);
    }
  }).catch(e=>{ loading=false; grid.innerHTML='<div style="padding:20px;color:#e74c3c">Error: '+e.message+'</div>'; });
}

function doSearch(){ loadCatalog(qInput.value.trim(), false); }
loadCatalog('', false);

document.querySelectorAll('.cat-tab').forEach(btn=>{
  btn.onclick = ()=>{
    document.querySelectorAll('.cat-tab').forEach(x=>x.classList.remove('active'));
    btn.classList.add('active');
    currentCat = btn.dataset.cat;
    loadCatalog('', false);
  };
});
document.querySelector('.cat-tab[data-cat="/category/the-series-all/"]').classList.add('active');

function goHome(){
  try { video.pause(); } catch(_) {}
  if(hls){ hls.destroy(); hls=null; }
  video.removeAttribute('src');
  player.style.display='none'; tvControls.style.display='none';
  closeHistory();
  exitFullscreen();
  setTimeout(()=>{
    window.scrollTo({top:0, behavior:'instant'});
    const firstCard = lastFocusedCard || grid.querySelector('.card');
    if(firstCard) firstCard.focus();
  }, 150);
}

// 🔧 FIX: backToEpisodes — ไม่ pause / ไม่ destroy hls (ตาม Handoff §6/§7)
function backToEpisodes(){
  if (document.fullscreenElement) document.exitFullscreen();
  document.body.classList.add('in-ep-select');
  video.style.display = '';
  showNativeControls();  // แสดง controls ในโหมด EP select
  showStatus('เลือกตอนที่ต้องการเล่นด้านล่าง');
  const active = epsBox.querySelector('button.active') || epsBox.querySelector('button');
  if(active){ active.focus(); active.scrollIntoView({behavior:'smooth', block:'center'}); }
  const bp = document.getElementById('bottomPanel');
  if(bp) bp.scrollIntoView({behavior:'smooth', block:'end'});
}

async function openMeta(slug, startEp=1, seriesName='', poster=''){
  currentSeriesSlug=slug; currentRef='https://wow-drama.com/'+slug+'/';
  currentSeriesName = seriesName || slug;
  currentSeriesPoster = poster || '';
  epsBox.innerHTML='กำลังโหลดตอน...';
  player.style.display='flex';
  pTitle.textContent = currentSeriesName;
  document.body.classList.remove('in-ep-select');  // 🔧 FIX: reset mode
  try { video.pause(); } catch(_) {}
  video.removeAttribute('src');
  video.style.display = '';
  if(hls){ hls.destroy(); hls=null; }
  try{
    const res=await fetch('/api/meta/'+encodeURIComponent(slug)).then(r=>r.json());
    currentTotalEps = res.episodes ? res.episodes.length : 0;
    epsBox.innerHTML='';
    if(!res.episodes||!res.episodes.length){ epsBox.innerHTML='<span style="color:#888">ไม่พบตอน</span>'; return; }
    let targetBtn = null;
    res.episodes.forEach((ep, i)=>{
      const b=document.createElement('button');
      b.textContent=ep.title; b.dataset.epNum=ep.ep; b.tabIndex=0;
      b.onclick=()=>{
        document.querySelectorAll('#eps button').forEach(x=>x.classList.remove('active'));
        b.classList.add('active');
        document.body.classList.remove('in-ep-select'); // 🔧 FIX: ออกจาก EP select mode
        playEp(slug, ep.ep, ep.title);
      };
      epsBox.appendChild(b);
      if (String(ep.ep) === String(startEp)) targetBtn = b;
    });
    if (targetBtn){ targetBtn.classList.add('active'); targetBtn.focus(); playEp(slug, targetBtn.dataset.epNum, targetBtn.textContent); }
    else if (epsBox.querySelector('button')) { const first = epsBox.querySelector('button'); first.focus(); playEp(slug, first.dataset.epNum, first.textContent); }
  }catch(e){ epsBox.innerHTML='<span style="color:#e74c3c">Error: '+e.message+'</span>'; }
}

async function playEp(slug, epNum, epTitle){
  currentEpNum=epNum; pTitle.textContent=(epTitle||('ตอนที่ '+epNum));
  video.style.display = '';
  document.body.classList.remove('in-ep-select');  // 🔧 FIX: reset EP select mode
  showStatus('กำลังดึงลิงก์เล่น...');
  try { video.pause(); } catch(_) {}
  if(hls){ hls.destroy(); hls=null; }
  recordHistory(slug, currentSeriesName, currentSeriesPoster, epNum, currentTotalEps);
  try{
    const res=await fetch('/api/stream/'+encodeURIComponent(slug)+'/'+encodeURIComponent(epNum)).then(r=>r.json());
    if(!res.url){ showStatus('ดึงลิงก์ไม่ได้: '+(res.error||'ไม่พบวิดีโอ')); return; }
    const proxied='/proxy?url='+encodeURIComponent(res.url)+'&ref='+encodeURIComponent(res.referer||currentRef);
    showStatus('กำลังเล่น...');
    if(Hls.isSupported() && res.url.includes('.m3u8')){
      hls=new Hls({ xhrSetup:(xhr)=>{ xhr.withCredentials=false; } });
      hls.loadSource(proxied); hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, async ()=>{
        showStatus('');
        try { await video.play(); } catch(_) {}
        await autoFullscreen();
        setTimeout(()=>{ try{video.focus();}catch(_){} }, 300);
      });
      hls.on(Hls.Events.ERROR,(_,data)=>{ if(data.fatal) showStatus('HLS Error: '+data.type+' / '+data.details); });
    }else{
      video.src=proxied;
      video.onloadedmetadata = async ()=>{
        try { await video.play(); } catch(_) {}
        await autoFullscreen();
        showStatus('');
      };
      video.onerror = ()=> showStatus('เล่นวิดีโอไม่ได้ (MIME/format)');
    }
  }catch(e){ showStatus('Error: '+e.message); }
}

btnBackEp.onclick = ()=> backToEpisodes();
btnHomePlay.onclick = ()=> goHome();
btnPlay.onclick = ()=>{ if(video.paused) video.play(); else video.pause(); };
btnRew.onclick = ()=>{ video.currentTime = Math.max(0, video.currentTime - 10); };
btnFwd.onclick = ()=>{ video.currentTime = Math.min(video.duration || 1e9, video.currentTime + 10); };
btnFS.onclick = ()=>{ if(document.fullscreenElement) exitFullscreen(); else enterFullscreen(); };

// 🔧 FIX: บังคับ controls=false ตอน play ถ้าอยู่ fullscreen
video.addEventListener('play', async ()=>{
  btnPlay.textContent='⏸';
  if(document.fullscreenElement || document.body.classList.contains('is-fullscreen')){
    video.controls = false;
  }
  if(!document.fullscreenElement) await autoFullscreen();
});
video.addEventListener('pause', ()=>{ btnPlay.textContent='▶'; });

// 🔧 FIX: fullscreenchange — ซ่อน/แสดง native controls ตามสถานะ
document.addEventListener('fullscreenchange', ()=>{
  if(document.fullscreenElement){
    document.body.classList.add('is-fullscreen');
    hideNativeControls();
  }else{
    document.body.classList.remove('is-fullscreen');
    showNativeControls();
  }
});

document.addEventListener('keydown', (e)=>{
  if(e.key==='Home' || e.keyCode===3){ e.preventDefault(); goHome(); return; }
  if(e.key==='Escape' || e.key==='GoBack' || e.key==='Backspace' || e.keyCode===4){
    if(historyModal.style.display==='flex'){ e.preventDefault(); closeHistory(); return; }
    if(document.fullscreenElement){ e.preventDefault(); exitFullscreen(); return; }
    if(player.style.display==='flex'){
      if(document.body.classList.contains('in-ep-select')){
        document.body.classList.remove('in-ep-select');  // 🔧 FIX: ออกจาก EP select mode
        return;
      }
      e.preventDefault(); backToEpisodes(); return;
    }
  }
  if(e.key==='MediaPlayPause'){ e.preventDefault(); if(video.paused) video.play(); else video.pause(); return; }
  if(e.key==='MediaRewind'){ e.preventDefault(); video.currentTime = Math.max(0, video.currentTime - 10); return; }
  if(e.key==='MediaFastForward'){ e.preventDefault(); video.currentTime = Math.min(video.duration||1e9, video.currentTime + 10); return; }
  if(document.activeElement===qInput && e.key==='Enter'){ e.preventDefault(); doSearch(); return; }
  if(player.style.display==='flex' && !document.activeElement.closest('#floatingBar') && !document.activeElement.closest('#eps') && !document.activeElement.closest('#tvControls')){
    if(e.key==='ArrowLeft'){ e.preventDefault(); video.currentTime = Math.max(0, video.currentTime - 10); return; }
    if(e.key==='ArrowRight'){ e.preventDefault(); video.currentTime = Math.min(video.duration||1e9, video.currentTime + 10); return; }
  }
  if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)){
    const el = document.activeElement;
    if(el && el.classList && el.classList.contains('card')) lastFocusedCard = el;
  }
});
</script>
</body>
</html>`);
});

// ---------------- Image Proxy ----------------
app.get('/proxy-img', async (req, res) => {
  try {
    let target = req.query.url;
    if (!target) return res.status(400).send('missing url');
    if (target.startsWith('/')) target = BASE_URL + target;
    if (target.startsWith('//')) target = 'https:' + target;
    try { target = new URL(target).toString(); } catch(_) {}

    const imgKey = 'img:' + target;
    const cachedImg = getCache(imgKey);
    if (cachedImg) {
      res.setHeader('Content-Type', cachedImg.ct);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.send(cachedImg.buf);
    }

    const r = await axios.get(target, {
      responseType: 'arraybuffer',
      headers: {
        'User-Agent': UA, 'Referer': BASE_URL + '/', 'Origin': BASE_URL,
        'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
        'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8'
      },
      timeout: 20000, maxRedirects: 5, validateStatus: () => true
    });
    const ct = r.headers['content-type'] || 'image/webp';
    const buf = Buffer.from(r.data);
    setCache(imgKey, { ct, buf }, 10 * 60 * 1000);
    res.setHeader('Content-Type', ct);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(buf);
  } catch (e) {
    res.status(500).send('img proxy error: ' + e.message);
  }
});

// ---------------- Catalog ----------------
app.get('/api/catalog', async (req, res) => {
  try {
    const search = req.query.search;
    const cat = req.query.cat || '/category/the-series-all/';
    const page = parseInt(req.query.page, 10) || 1;

    const cacheKey = `catalog:${cat}:${search || ''}:${page}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    let url;
    if (search) {
      url = `${BASE_URL}/?s=${encodeURIComponent(search)}` + (page > 1 ? `&paged=${page}` : '');
    } else {
      const cleanCat = cat.startsWith('/') ? cat : '/' + cat;
      url = page > 1 ? `${BASE_URL}${cleanCat}page/${page}/` : `${BASE_URL}${cleanCat}`;
    }

    const html = await fetchHtml(url);
    const $ = cheerio.load(html);
    const metas = [];
    const seen = new Set();

    $('div.-movie, article.movie, .item-movies').each((_, el) => {
      const a = $(el).find('a[href*="/"]').first();
      const href = a.attr('href');
      if (!href) return;
      const slug = href.split('/').filter(Boolean).pop();
      if (!slug || seen.has(slug)) return;
      seen.add(slug);

      const imgTag = $(el).find('img').first();
      let img = imgTag.attr('data-wpfc-original-src') || imgTag.attr('data-src') || imgTag.attr('data-lazy-src') || imgTag.attr('src') || '';
      if (img.startsWith('data:')) img = '';
      if (img.startsWith('//')) img = 'https:' + img;
      if (img.startsWith('/')) img = BASE_URL + img;
      try { img = new URL(img).toString(); } catch(_) {}

      const title = $(el).find('h2, h3, .title').text().trim() || a.attr('title') || imgTag.attr('alt') || slug;

      let lang = '';
      const langText = $(el).find('.imdb').text().trim();
      if (langText.includes('พากย์')) lang = 'dub';
      else if (langText.includes('ซับ')) lang = 'sub';

      let status = '';
      const statusText = $(el).find('.qa-label').text().trim();
      if (statusText.includes('จบแล้ว')) status = 'finished';
      else if (statusText.includes('ยังไม่จบ')) status = 'ongoing';

      metas.push({
        slug, name: title, lang, status,
        poster: img
      });
    });

    const hasNext = $('.pagination a.next, a.next.page-numbers').length > 0 || metas.length >= 12;
    const result = { metas, page, hasNext, cat };
    setCache(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.json({ metas: [], page: 1, hasNext: false, error: e.message });
  }
});

// ---------------- Meta ----------------
app.get('/api/meta/:slug', async (req, res) => {
  try {
    const slug = req.params.slug;
    const cacheKey = `meta:${slug}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const pageUrl = `${BASE_URL}/${slug}/`;
    const html = await fetchHtml(pageUrl);
    const $ = cheerio.load(html);

    const episodes = [];
    const seen = new Set();
    let idx = 0;

    $('div.miru-ep-btn[data-ep-id], span.episode[episode-id], .mp-ep-btn[data-id], a.episode').each((_, el) => {
      const epId = $(el).attr('data-ep-id') || $(el).attr('episode-id') || $(el).attr('data-id');
      if (!epId || seen.has(epId)) return;
      seen.add(epId);
      idx++;
      const title = $(el).find('.miru-ep-title').text().trim() || $(el).attr('title') || $(el).text().trim() || `ตอนที่ ${idx}`;
      episodes.push({ ep: String(idx), id: String(epId), title });
    });

    episodes.sort((a, b) => parseInt(a.ep) - parseInt(b.ep));
    const result = { episodes, total: episodes.length };
    setCache(cacheKey, result);
    res.json(result);
  } catch (e) {
    res.json({ episodes: [], total: 0, error: e.message });
  }
});

// ---------------- Stream ----------------
async function resolveM3u8FromEmbed(embedUrl, pageUrl) {
  try {
    const embedHtml = await fetchHtml(embedUrl, pageUrl);
    let m3u8 = findM3u8(embedHtml);
    if (m3u8) return m3u8;
    const vsMatch = embedHtml.match(/"videoSources"\s*:\s*\[\s*\{\s*"file"\s*:\s*"([^"]+)"/);
    if (vsMatch) return cleanText(vsMatch[1]);
    const idMatch = embedUrl.match(/\/(?:embed|play)\/([A-Za-z0-9_-]+)/);
    if (idMatch && idMatch[1]) {
      const id = idMatch[1];
      const host = new URL(embedUrl).origin;
      if (embedUrl.includes('getplay-cdn.com')) return `${host}/api/stream/${id}/index.m3u8`;
      const tokenMatch = embedHtml.match(/token["']?\s*[:=]\s*["']([^"']+)["']/i);
      const expiresMatch = embedHtml.match(/expires["']?\s*[:=]\s*["']?(\d+)["']?/i);
      if (tokenMatch && tokenMatch[1]) return `${host}/api/stream/${id}/playerlist.m3u8?token=${tokenMatch[1]}&expires=${expiresMatch ? expiresMatch[1] : ''}&parent=wow-drama.com`;
      return `${host}/api/stream/${id}/index.m3u8`;
    }
    return '';
  } catch (e) { return ''; }
}

app.get('/api/stream/:slug/:epNum', async (req, res) => {
  try {
    const { slug, epNum } = req.params;
    const cacheKey = `stream:${slug}:${epNum}`;
    const cached = getCache(cacheKey);
    if (cached) return res.json(cached);

    const pageUrl = `${BASE_URL}/${slug}/`;
    const html = await fetchHtml(pageUrl);
    const nonce = extractNonce(html);

    const $ = cheerio.load(html);
    let epId = '';
    $('div.miru-ep-btn[data-ep-id], span.episode[episode-id], .mp-ep-btn[data-id]').each((_, el) => {
      const id = $(el).attr('data-ep-id') || $(el).attr('episode-id') || $(el).attr('data-id');
      const idx = $(el).index() + 1;
      if (String(idx) === String(epNum)) epId = id;
    });

    let finalUrl = '';
    let embedUrl = '';

    for (const serverIdx of [0, 1]) {
      try {
        const raw = await postAjax(
          `${BASE_URL}/wp-admin/admin-ajax.php`,
          { action: 'miru_get_api_player_url', ep_id: epId || epNum, server_idx: String(serverIdx), nonce },
          pageUrl
        );
        let m3u8 = findM3u8(raw);
        if (m3u8) { finalUrl = m3u8; break; }
        embedUrl = findEmbedUrl(raw);
        if (embedUrl) {
          m3u8 = await resolveM3u8FromEmbed(embedUrl, pageUrl);
          if (m3u8) { finalUrl = m3u8; break; }
        }
      } catch (_) {}
    }

    const result = {
      url: finalUrl,
      embedUrl,
      referer: pageUrl,
      error: finalUrl ? undefined : 'ไม่พบลิงก์วิดีโอ'
    };
    if (finalUrl) setCache(cacheKey, result, 2 * 60 * 1000);
    res.json(result);
  } catch (e) {
    res.json({ url: '', error: e.message });
  }
});

// ---------------- Proxy ----------------
app.get('/proxy', async (req, res) => {
  try {
    const target = req.query.url;
    const ref = req.query.ref || (BASE_URL + '/');
    if (!target) return res.status(400).send('missing url');
    const headers = {
      'User-Agent': UA, 'Referer': ref, 'Origin': BASE_URL,
      'Accept': '*/*', 'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
      'Cookie': cookieJar
    };
    const r = await axios.get(target, {
      responseType: 'stream', headers, timeout: 30000, maxRedirects: 5, validateStatus: () => true
    });
    const ct = r.headers['content-type'] || '';
    const isM3u8 = target.includes('.m3u8') || ct.includes('mpegurl') || ct.includes('m3u8');
    if (isM3u8) {
      const chunks = [];
      for await (const c of r.data) chunks.push(c);
      const text = Buffer.concat(chunks).toString('utf8');
      const base = new URL(target);
      const rewrite = (line) => {
        line = line.trim();
        if (!line) return line;
        if (line.startsWith('#EXT-X-KEY') || line.startsWith('#EXT-X-MAP')) {
          return line.replace(/URI="([^"]+)"/g, (_, u) => {
            const abs = new URL(u, base).toString();
            return `URI="/proxy?url=${encodeURIComponent(abs)}&ref=${encodeURIComponent(ref)}"`;
          });
        }
        if (line.startsWith('#')) return line;
        const abs = new URL(line, base).toString();
        return `/proxy?url=${encodeURIComponent(abs)}&ref=${encodeURIComponent(ref)}`;
      };
      const rewritten = text.split('\n').map(rewrite).join('\n');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-cache');
      return res.send(rewritten);
    }
    res.setHeader('Content-Type', ct || 'video/mp2t');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    r.data.pipe(res);
  } catch (e) {
    res.status(500).send('proxy error: ' + e.message);
  }
});

// ---------------- Warm Cache ----------------
async function warmCache() {
  try {
    console.log('Warming cache...');
    const cat = '/category/the-series-all/';
    const html = await fetchHtml(`${BASE_URL}${cat}`);
    const $ = cheerio.load(html);
    const metas = [];
    const seen = new Set();
    $('div.-movie, article.movie, .item-movies').each((_, el) => {
      const a = $(el).find('a[href*="/"]').first();
      const href = a.attr('href');
      if (!href) return;
      const slug = href.split('/').filter(Boolean).pop();
      if (!slug || seen.has(slug)) return;
      seen.add(slug);
      const imgTag = $(el).find('img').first();
      let img = imgTag.attr('data-wpfc-original-src') || imgTag.attr('data-src') || imgTag.attr('data-lazy-src') || imgTag.attr('src') || '';
      if (img.startsWith('data:')) img = '';
      if (img.startsWith('//')) img = 'https:' + img;
      if (img.startsWith('/')) img = BASE_URL + img;
      try { img = new URL(img).toString(); } catch(_) {}
      const title = $(el).find('h2, h3, .title').text().trim() || a.attr('title') || imgTag.attr('alt') || slug;
      let lang = '';
      const langText = $(el).find('.imdb').text().trim();
      if (langText.includes('พากย์')) lang = 'dub';
      else if (langText.includes('ซับ')) lang = 'sub';
      let status = '';
      const statusText = $(el).find('.qa-label').text().trim();
      if (statusText.includes('จบแล้ว')) status = 'finished';
      else if (statusText.includes('ยังไม่จบ')) status = 'ongoing';
      metas.push({
        slug, name: title, lang, status,
        poster: img
      });
    });
    setCache(`catalog:${cat}::1`, { metas, page: 1, hasNext: true, cat });
    console.log('Cache warmed:', metas.length, 'items');
  } catch (e) {
    console.log('Warm cache failed:', e.message);
  }
}

// ---------------- Start ----------------
const PORT = process.env.PORT || 8080;
app.listen(PORT, () => {
  console.log(`WowDrama Web TV running on http://localhost:${PORT}`);
  warmCache();
});
