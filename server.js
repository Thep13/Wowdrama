const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const cloudscraper = require('cloudscraper');
const cors = require('cors');

const app = express();
app.use(cors());

const BASE_URL = 'https://wow-drama.com';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

async function fetchHtml(url, referer = BASE_URL + '/') {
  try {
    return await cloudscraper({
      uri: url,
      method: 'GET',
      headers: { 'User-Agent': UA, 'Referer': referer, 'Accept-Language': 'th-TH,th;q=0.9' },
      timeout: 30000
    });
  } catch (e) {
    const res = await axios.get(url, { headers: { 'User-Agent': UA, 'Referer': referer } });
    return res.data;
  }
}

// หน้าเว็บหลัก
app.get('/', (req, res) => {
  res.send(`<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>WowDrama Web</title>
<style>
  body { background:#111; color:#eee; font-family:sans-serif; margin:0; padding:16px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(140px,1fr)); gap:12px; }
  .card { background:#222; border-radius:8px; overflow:hidden; cursor:pointer; }
  .card img { width:100%; height:200px; object-fit:cover; }
  .card .t { padding:6px; font-size:13px; }
  #player { position:fixed; inset:0; background:#000; display:none; flex-direction:column; z-index:99; }
  #player video { width:100%; height:100%; background:#000; }
  #close { position:absolute; top:10px; right:10px; z-index:100; background:#e33; color:#fff; border:0; padding:8px 14px; border-radius:6px; }
  #eps { display:flex; flex-wrap:wrap; gap:6px; padding:8px; background:#1a1a1a; }
  #eps button { background:#333; color:#eee; border:0; padding:6px 10px; border-radius:4px; cursor:pointer; }
</style>
<script src="https://cdn.jsdelivr.net/npm/hls.js@1.5.15"></script>
</head>
<body>
<h1>WowDrama</h1>
<div id="grid" class="grid"></div>

<div id="player">
  <button id="close">ปิด</button>
  <video id="video" controls playsinline></video>
  <div id="eps"></div>
</div>

<script>
let currentSlug = '';
const grid = document.getElementById('grid');
const player = document.getElementById('player');
const video = document.getElementById('video');
const epsBox = document.getElementById('eps');

fetch('/api/catalog').then(r => r.json()).then(data => {
  data.metas.forEach(m => {
    const d = document.createElement('div');
    d.className = 'card';
    d.innerHTML = '<img src="' + m.poster + '"><div class="t">' + m.name + '</div>';
    d.onclick = () => openMeta(m.slug);
    grid.appendChild(d);
  });
});

async function openMeta(slug) {
  currentSlug = slug;
  const res = await fetch('/api/meta/' + encodeURIComponent(slug)).then(r => r.json());
  epsBox.innerHTML = '';
  res.episodes.forEach(ep => {
    const b = document.createElement('button');
    b.textContent = ep.title;
    b.onclick = () => playEp(slug, ep.id);
    epsBox.appendChild(b);
  });
  player.style.display = 'flex';
}

async function playEp(slug, epId) {
  video.pause();
  const res = await fetch('/api/stream/' + encodeURIComponent(slug) + '/' + encodeURIComponent(epId)).then(r => r.json());
  const url = res.url;
  if (!url) { alert('ดึงลิงก์ไม่ได้'); return; }

  // ผ่าน proxy ของเราเองเพื่อแนบ Referer
  const proxied = '/proxy?url=' + encodeURIComponent(url) + '&ref=' + encodeURIComponent('https://wow-drama.com/' + slug + '/');

  if (Hls.isSupported()) {
    const hls = new Hls();
    hls.loadSource(proxied);
    hls.attachMedia(video);
  } else {
    video.src = proxied;
  }
}

document.getElementById('close').onclick = () => {
  video.pause();
  player.style.display = 'none';
};
</script>
</body>
</html>`);
});

// API: รายการซีรี่ย์
app.get('/api/catalog', async (req, res) => {
  try {
    const html = await fetchHtml(`${BASE_URL}/category/the-series-all/`);
    const $ = cheerio.load(html);
    const metas = [];
    $('div.-movie, article.movie, .item-movies').each((_, el) => {
      const a = $(el).find('a').first();
      const href = a.attr('href');
      if (!href) return;
      const slug = href.split('/').filter(Boolean).pop();
      const title = $(el).find('h2, h3, .title').text().trim() || a.attr('title') || 'Unknown';
      const img = $(el).find('img').attr('data-src') || $(el).find('img').attr('src') || '';
      metas.push({ slug, name: title, poster: img });
    });
    res.json({ metas });
  } catch (e) {
    res.json({ metas: [], error: e.message });
  }
});

// API: รายการตอน
app.get('/api/meta/:slug', async (req, res) => {
  try {
    const slug = req.params.slug;
    const html = await fetchHtml(`${BASE_URL}/${slug}/`);
    const $ = cheerio.load(html);
    const episodes = [];
    let idx = 0;
    $('div.miru-ep-btn[data-ep-id], span.episode[episode-id], .mp-ep-btn[data-id]').each((_, el) => {
      const epId = $(el).attr('data-ep-id') || $(el).attr('episode-id') || $(el).attr('data-id');
      if (!epId) return;
      idx++;
      const title = $(el).find('.miru-ep-title').text().trim() || $(el).attr('title') || `ตอนที่ ${idx}`;
      episodes.push({ id: epId, title });
    });
    res.json({ episodes });
  } catch (e) {
    res.json({ episodes: [], error: e.message });
  }
});

// API: ดึงลิงก์ m3u8
app.get('/api/stream/:slug/:epId', async (req, res) => {
  try {
    const { slug, epId } = req.params;
    const pageUrl = `${BASE_URL}/${slug}/`;
    const html = await fetchHtml(pageUrl);
    const nonceMatch = html.match(/miruNonce\s*=\s*"([^"]+)"/);
    const nonce = nonceMatch ? nonceMatch[1] : '';

    let found = '';
    for (const serverIdx of [0, 1]) {
      try {
        const raw = await axios.post(
          `${BASE_URL}/wp-admin/admin-ajax.php`,
          new URLSearchParams({
            action: 'miru_get_api_player_url',
            ep_id: epId,
            server_idx: String(serverIdx),
            nonce
          }).toString(),
          {
            headers: {
              'User-Agent': UA,
              'Referer': pageUrl,
              'Origin': BASE_URL,
              'X-Requested-With': 'XMLHttpRequest',
              'Content-Type': 'application/x-www-form-urlencoded'
            },
            timeout: 20000
          }
        );
        const rawStr = typeof raw.data === 'string' ? raw.data : JSON.stringify(raw.data);
        const m = rawStr.match(/(https?:\/\/[^\s"'<>\\]+\.m3u8(?:\?[^\s"'<>\\]*)?)/);
        if (m) { found = m[1].replace(/\\\//g, '/'); break; }
      } catch (_) {}
    }
    res.json({ url: found });
  } catch (e) {
    res.json({ url: '', error: e.message });
  }
});

// Proxy: ดึง m3u8 + ts segment พร้อมแนบ Referer
app.get('/proxy', async (req, res) => {
  try {
    const target = req.query.url;
    const ref = req.query.ref || (BASE_URL + '/');
    if (!target) return res.status(400).send('missing url');

    const r = await axios.get(target, {
      responseType: 'stream',
      headers: { 'User-Agent': UA, 'Referer': ref, 'Origin': BASE_URL },
      timeout: 30000
    });

    const ct = r.headers['content-type'] || '';
    // ถ้าเป็น m3u8 ให้ rewrite URL ย่อยผ่าน /proxy ด้วย
    if (target.includes('.m3u8') || ct.includes('mpegurl')) {
      const chunks = [];
      for await (const c of r.data) chunks.push(c);
      const text = Buffer.concat(chunks).toString('utf8');
      const base = new URL(target);
      const rewritten = text.split('\n').map(line => {
        line = line.trim();
        if (!line || line.startsWith('#')) return line;
        const abs = new URL(line, base).toString();
        return `/proxy?url=${encodeURIComponent(abs)}&ref=${encodeURIComponent(ref)}`;
      }).join('\n');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      return res.send(rewritten);
    }

    res.setHeader('Content-Type', ct || 'video/mp2t');
    r.data.pipe(res);
  } catch (e) {
    res.status(500).send('proxy error: ' + e.message);
  }
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, () => console.log(`WowDrama Web running on http://localhost:${PORT}`));
