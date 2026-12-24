const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const cloudscraper = require('cloudscraper');
const cors = require('cors');

const app = express();
app.use(cors());

const BASE_URL = 'https://wow-drama.com';
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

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
    const res = await cloudscraper({
      uri: url,
      method: 'GET',
      headers,
      timeout: 30000,
      resolveWithFullResponse: true
    });
    saveCookies(res.headers && res.headers['set-cookie']);
    return res.body || res;
  } catch (e) {
    const res = await axios.get(url, { headers, timeout: 30000 });
    saveCookies(res.headers && res.headers['set-cookie']);
    return res.data;
  }
}

async function postAjax(url, bodyObj, referer) {
  const body = new URLSearchParams(bodyObj).toString();
  const headers = {
    'User-Agent': UA,
    'Referer': referer,
    'Origin': BASE_URL,
    'X-Requested-With': 'XMLHttpRequest',
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    'Accept': '*/*',
    'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
    'Cookie': cookieJar
  };
  try {
    const res = await axios.post(url, body, { headers, timeout: 25000 });
    saveCookies(res.headers && res.headers['set-cookie']);
    return typeof res.data === 'string' ? res.data : JSON.stringify(res.data);
  } catch (e) {
    const res = await cloudscraper({
      uri: url,
      method: 'POST',
      body,
      headers,
      timeout: 25000
    });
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
  return (t || '')
    .replace(/\\\//g, '/')
    .replace(/\\u0026/g, '&')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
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
<title>WowDrama Web</title>
<style>
  *{box-sizing:border-box}
  body{background:#0f0f12;color:#eee;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;margin:0;padding:14px}
  h1{font-size:22px;margin:6px 0 14px}
  .search{display:flex;gap:8px;margin-bottom:14px}
  .search input{flex:1;padding:10px;border-radius:8px;border:1px solid #333;background:#1a1a1f;color:#fff}
  .search button{padding:10px 14px;border-radius:8px;border:0;background:#6c5ce7;color:#fff;font-weight:600}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(125px,1fr));gap:10px}
  .card{background:#1b1b20;border-radius:10px;overflow:hidden;cursor:pointer}
  .card .poster{width:100%;aspect-ratio:2/3;background:#26262e;display:flex;align-items:center;justify-content:center;color:#555;font-size:12px}
  .card img{width:100%;height:100%;object-fit:cover;display:block}
  .card .t{padding:8px;font-size:13px;line-height:1.3}
  #loadMoreBtn{grid-column:1/-1;padding:12px;border-radius:8px;border:0;background:#6c5ce7;color:#fff;font-size:14px;font-weight:600;margin-top:10px;cursor:pointer}
  #player{position:fixed;inset:0;background:#000;display:none;flex-direction:column;z-index:999}
  .player-top{display:flex;justify-content:space-between;align-items:center;padding:10px 12px;background:#111}
  .player-top .title{font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-right:10px}
  .btn-close{background:#e74c3c;color:#fff;border:0;padding:8px 14px;border-radius:6px;font-weight:600}
  #videoWrap{flex:1;background:#000;position:relative;display:flex;align-items:center;justify-content:center}
  #video{width:100%;height:100%;background:#000}
  #status{position:absolute;top:12px;left:12px;background:rgba(0,0,0,.8);padding:8px 12px;border-radius:6px;font-size:13px;display:none;max-width:85%}
  #eps{display:flex;flex-wrap:wrap;gap:6px;padding:10px;background:#151519;max-height:28vh;overflow-y:auto}
  #eps button{background:#2a2a33;color:#eee;border:0;padding:8px 12px;border-radius:6px;font-size:13px}
  #eps button.active{background:#6c5ce7}
  #servers{display:flex;gap:6px;padding:8px 10px;background:#111;flex-wrap:wrap}
  #servers button{background:#2a2a33;color:#eee;border:0;padding:6px 12px;border-radius:6px;font-size:12px}
  #servers button.active{background:#00b894;color:#000;font-weight:700}
</style>
<script src="https://cdn.jsdelivr.net/npm/hls.js@1.5.17"></script>
</head>
<body>
<h1>WowDrama</h1>
<div class="search">
  <input id="q" placeholder="ค้นหาซีรี่ย์..." />
  <button onclick="doSearch()">ค้นหา</button>
</div>
<div id="grid" class="grid">กำลังโหลด...</div>

<div id="player">
  <div class="player-top">
    <div class="title" id="pTitle">กำลังเล่น</div>
    <button class="btn-close" onclick="closePlayer()">ปิด</button>
  </div>
  <div id="videoWrap">
    <video id="video" controls playsinline></video>
    <div id="status"></div>
  </div>
  <div id="servers"></div>
  <div id="eps"></div>
</div>

<script>
let currentSlug='', currentEpId='', currentRef='', hls=null;
let currentSearch='', currentPage=1, loading=false;
const grid=document.getElementById('grid'), player=document.getElementById('player'),
      video=document.getElementById('video'), epsBox=document.getElementById('eps'),
      serversBox=document.getElementById('servers'), statusBox=document.getElementById('status'),
      pTitle=document.getElementById('pTitle');

function showStatus(m){ if(!m){statusBox.style.display='none';return;} statusBox.textContent=m; statusBox.style.display='block'; }

function loadCatalog(search, append=false){
  if(loading) return;
  loading = true;
  if(!append){
    currentSearch = search || '';
    currentPage = 1;
    grid.innerHTML = 'กำลังโหลด...';
  } else {
    const b = document.getElementById('loadMoreBtn');
    if(b) b.textContent = 'กำลังโหลด...';
  }
  const params = new URLSearchParams();
  if(currentSearch) params.set('search', currentSearch);
  params.set('page', currentPage);
  fetch('/api/catalog?' + params.toString())
    .then(r => r.json())
    .then(data => {
      loading = false;
      if(!append) grid.innerHTML = '';
      (data.metas || []).forEach(m => {
        const d = document.createElement('div');
        d.className = 'card';
        const imgHtml = m.poster ? '<img src="'+m.poster+'" onerror="this.style.display=\\'none\\'">' : '<div class="poster">ไม่มีปก</div>';
        d.innerHTML = '<div class="poster">'+imgHtml+'</div><div class="t">'+m.name+'</div>';
        d.onclick = () => openMeta(m.slug);
        grid.appendChild(d);
      });
      let btn = document.getElementById('loadMoreBtn');
      if(btn) btn.remove();
      if(data.hasNext){
        btn = document.createElement('button');
        btn.id = 'loadMoreBtn';
        btn.textContent = 'โหลดเพิ่มเติม (หน้า ' + (currentPage + 1) + ')';
        btn.onclick = () => { currentPage += 1; loadCatalog(currentSearch, true); };
        grid.appendChild(btn);
      }
    })
    .catch(e => {
      loading = false;
      grid.innerHTML = '<div style="padding:20px;color:#e74c3c">Error: '+e.message+'</div>';
    });
}

function doSearch(){ loadCatalog(document.getElementById('q').value.trim(), false); }
loadCatalog('', false);

async function openMeta(slug){
  currentSlug=slug; currentRef='https://wow-drama.com/'+slug+'/';
  epsBox.innerHTML='กำลังโหลดตอน...'; serversBox.innerHTML='';
  player.style.display='flex'; pTitle.textContent=slug; video.pause(); video.removeAttribute('src');
  try{
    const res=await fetch('/api/meta/'+encodeURIComponent(slug)).then(r=>r.json());
    epsBox.innerHTML='';
    if(!res.episodes||!res.episodes.length){ epsBox.innerHTML='<span style="color:#888">ไม่พบตอน</span>'; return; }
    res.episodes.forEach(ep=>{
      const b=document.createElement('button'); b.textContent=ep.title; b.dataset.epId=ep.id;
      b.onclick=()=>{ document.querySelectorAll('#eps button').forEach(x=>x.classList.remove('active')); b.classList.add('active'); playEp(slug,ep.id,ep.title,0); };
      epsBox.appendChild(b);
    });
  }catch(e){ epsBox.innerHTML='<span style="color:#e74c3c">Error: '+e.message+'</span>'; }
}

async function playEp(slug, epId, epTitle, serverIdx){
  currentEpId=epId; pTitle.textContent=epTitle||'กำลังเล่น';
  showStatus('กำลังดึงลิงก์เล่น...'); video.pause();
  if(hls){ hls.destroy(); hls=null; }
  try{
    const res=await fetch('/api/stream/'+encodeURIComponent(slug)+'/'+encodeURIComponent(epId)+'?server='+serverIdx).then(r=>r.json());
    if(!res.url){ showStatus('ดึงลิงก์ไม่ได้: '+(res.error||'ไม่พบ m3u8')); return; }
    serversBox.innerHTML='';
    [0,1].forEach(idx=>{
      const b=document.createElement('button'); b.textContent='Server '+idx;
      if(idx===serverIdx) b.classList.add('active');
      b.onclick=()=>playEp(slug,epId,epTitle,idx);
      serversBox.appendChild(b);
    });
    const proxied='/proxy?url='+encodeURIComponent(res.url)+'&ref='+encodeURIComponent(currentRef)+'&embed='+encodeURIComponent(res.embedUrl||'');
    showStatus('กำลังเล่น...');
    if(Hls.isSupported()){
      hls=new Hls({ xhrSetup:(xhr)=>{ xhr.withCredentials=false; } });
      hls.loadSource(proxied); hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED,()=>{ showStatus(''); video.play().catch(()=>{}); });
      hls.on(Hls.Events.ERROR,(_,data)=>{ if(data.fatal) showStatus('HLS Error: '+data.type+' / '+data.details); });
    }else{
      video.src=proxied; video.play().catch(()=>{}); showStatus('');
    }
  }catch(e){ showStatus('Error: '+e.message); }
}
function closePlayer(){ video.pause(); if(hls){hls.destroy();hls=null;} player.style.display='none'; }
</script>
</body>
</html>`);
});

// ---------------- Catalog ----------------
app.get('/api/catalog', async (req, res) => {
  try {
    const search = req.query.search;
    const page = parseInt(req.query.page, 10) || 1;

    let url;
    if (search) {
      url = page > 1
        ? `${BASE_URL}/page/${page}/?s=${encodeURIComponent(search)}`
        : `${BASE_URL}/?s=${encodeURIComponent(search)}`;
    } else {
      url = page > 1
        ? `${BASE_URL}/category/the-series-all/page/${page}/`
        : `${BASE_URL}/category/the-series-all/`;
    }

    const html = await fetchHtml(url);
    const $ = cheerio.load(html);
    const metas = [];
    const seen = new Set();

    $('div.-movie, article.movie, .item-movies, .movies article, .movie-item, .post-item').each((_, el) => {
      const a = $(el).find('a[href]').first();
      let href = a.attr('href');
      if (!href) return;
      if (href.startsWith('/')) href = BASE_URL + href;
      const slug = href.split('/').filter(Boolean).pop();
      if (!slug || seen.has(slug)) return;
      seen.add(slug);

      const title = $(el).find('h2, h3, .title, .entry-title').text().trim() || a.attr('title') || $(el).find('img').attr('alt') || slug;
      let img = $(el).find('img').attr('data-src') || $(el).find('img').attr('data-lazy-src') || $(el).find('img').attr('data-original') || $(el).find('img').attr('data-wpfc-original-src') || $(el).find('img').attr('src') || '';
      if (img.startsWith('//')) img = 'https:' + img;
      if (img.startsWith('/')) img = BASE_URL + img;

      metas.push({ slug, name: title, poster: img });
    });

    const hasNext =
      $('a.next.page-numbers, a.nextpostslink, .pagination a.next').length > 0 ||
      metas.length >= 12;

    res.json({ metas, page, hasNext });
  } catch (e) {
    res.json({ metas: [], page: 1, hasNext: false, error: e.message });
  }
});

// ---------------- Meta ----------------
app.get('/api/meta/:slug', async (req, res) => {
  try {
    const slug = req.params.slug;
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
      episodes.push({ id: epId, title });
    });
    res.json({ episodes });
  } catch (e) {
    res.json({ episodes: [], error: e.message });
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

      if (embedUrl.includes('getplay-cdn.com')) {
        return `${host}/api/stream/${id}/index.m3u8`;
      }

      const tokenMatch = embedHtml.match(/token["']?\s*[:=]\s*["']([^"']+)["']/i);
      const expiresMatch = embedHtml.match(/expires["']?\s*[:=]\s*["']?(\d+)["']?/i);
      if (tokenMatch && tokenMatch[1]) {
        return `${host}/api/stream/${id}/playerlist.m3u8?token=${tokenMatch[1]}&expires=${expiresMatch ? expiresMatch[1] : ''}&parent=wow-drama.com`;
      }

      return `${host}/api/stream/${id}/index.m3u8`;
    }
    return '';
  } catch (e) {
    return '';
  }
}

app.get('/api/stream/:slug/:epId', async (req, res) => {
  try {
    const { slug, epId } = req.params;
    const serverOnly = req.query.server !== undefined ? parseInt(req.query.server, 10) : null;
    const pageUrl = `${BASE_URL}/${slug}/`;
    const html = await fetchHtml(pageUrl);
    const nonce = extractNonce(html);

    const serverList = serverOnly !== null ? [serverOnly] : [0, 1];
    let finalUrl = '';
    let embedUrl = '';
    let debug = [];

    for (const serverIdx of serverList) {
      try {
        const raw = await postAjax(
          `${BASE_URL}/wp-admin/admin-ajax.php`,
          { action: 'miru_get_api_player_url', ep_id: epId, server_idx: String(serverIdx), nonce },
          pageUrl
        );
        debug.push({ serverIdx, raw: raw.slice(0, 300) });

        let m3u8 = findM3u8(raw);
        if (m3u8) { finalUrl = m3u8; break; }

        embedUrl = findEmbedUrl(raw);
        if (embedUrl) {
          debug.push({ serverIdx, embedUrl });
          m3u8 = await resolveM3u8FromEmbed(embedUrl, pageUrl);
          if (m3u8) { finalUrl = m3u8; break; }
        }
      } catch (e) {
        debug.push({ serverIdx, error: e.message });
      }
    }

    res.json({ url: finalUrl, embedUrl, nonce, servers: serverList, debug: serverOnly !== null ? debug : undefined });
  } catch (e) {
    res.json({ url: '', error: e.message });
  }
});

// ---------------- Debug ----------------
app.get('/api/debug/:slug/:epId', async (req, res) => {
  const { slug, epId } = req.params;
  const pageUrl = `${BASE_URL}/${slug}/`;
  try {
    const html = await fetchHtml(pageUrl);
    const nonce = extractNonce(html);
    const out = { nonce, responses: [] };
    for (const serverIdx of [0, 1, 2]) {
      try {
        const raw = await postAjax(
          `${BASE_URL}/wp-admin/admin-ajax.php`,
          { action: 'miru_get_api_player_url', ep_id: epId, server_idx: String(serverIdx), nonce },
          pageUrl
        );
        out.responses.push({ serverIdx, raw: raw.slice(0, 1500) });
      } catch (e) {
        out.responses.push({ serverIdx, error: e.message });
      }
    }
    res.json(out);
  } catch (e) {
    res.json({ error: e.message });
  }
});

// ---------------- Proxy ----------------
app.get('/proxy', async (req, res) => {
  try {
    const target = req.query.url;
    const ref = req.query.ref || (BASE_URL + '/');
    const embed = req.query.embed || ref;
    if (!target) return res.status(400).send('missing url');

    const isCdn = target.includes('getplay-cdn.com') || target.includes('ok-hd.com') || target.includes('ok-720.com');
    const headers = {
      'User-Agent': UA,
      'Referer': isCdn ? embed : ref,
      'Origin': isCdn ? new URL(embed).origin : BASE_URL,
      'Accept': '*/*',
      'Accept-Language': 'th-TH,th;q=0.9,en;q=0.8',
      'Cookie': cookieJar
    };

    const r = await axios.get(target, {
      responseType: 'stream',
      headers,
      timeout: 30000,
      maxRedirects: 5,
      validateStatus: () => true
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
            return `URI="/proxy?url=${encodeURIComponent(abs)}&ref=${encodeURIComponent(ref)}&embed=${encodeURIComponent(embed)}"`;
          });
        }
        if (line.startsWith('#')) return line;
        const abs = new URL(line, base).toString();
        return `/proxy?url=${encodeURIComponent(abs)}&ref=${encodeURIComponent(ref)}&embed=${encodeURIComponent(embed)}`;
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

// ---------------- Start ----------------
const PORT = process.env.PORT || 8080;
app.listen(PORT, () => console.log(`WowDrama Web running on http://localhost:${PORT}`));
