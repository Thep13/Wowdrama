// ====== แทนที่ 2 ส่วนนี้ใน server.js ======

// 1) แก้ /api/catalog ให้รูปขึ้นครบ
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
      let img =
        $(el).find('img').attr('data-src') ||
        $(el).find('img').attr('data-lazy-src') ||
        $(el).find('img').attr('data-original') ||
        $(el).find('img').attr('src') ||
        '';
      if (img && img.startsWith('//')) img = 'https:' + img;
      if (img && img.startsWith('/')) img = BASE_URL + img;
      metas.push({ slug, name: title, poster: img });
    });
    res.json({ metas });
  } catch (e) {
    res.json({ metas: [], error: e.message });
  }
});

// 2) แก้ /api/stream/:slug/:epId ให้ดึง nonce + วน server + ถอด iframe
app.get('/api/stream/:slug/:epId', async (req, res) => {
  try {
    const { slug, epId } = req.params;
    const pageUrl = `${BASE_URL}/${slug}/`;
    const html = await fetchHtml(pageUrl);

    // ดึง nonce หลายแบบ
    let nonce = '';
    const patterns = [
      /miruNonce\s*=\s*["']([^"']+)["']/,
      /data-nonce\s*=\s*["']([^"']+)["']/,
      /"nonce"\s*:\s*"([^"]+)"/
    ];
    for (const p of patterns) {
      const m = html.match(p);
      if (m) { nonce = m[1]; break; }
    }

    let finalUrl = '';
    let debug = [];

    for (const serverIdx of [0, 1, 2]) {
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
        debug.push({ serverIdx, len: rawStr.length, sample: rawStr.slice(0, 300) });

        // 1) หา m3u8 ก่อน
        const m3u8 = rawStr.match(/(https?:\/\/[^\s"'<>\\]+\.m3u8(?:\?[^\s"'<>\\]*)?)/);
        if (m3u8) {
          finalUrl = m3u8[1].replace(/\\\//g, '/');
          break;
        }

        // 2) ถ้าเป็น iframe / embed ให้ fetch ต่อ
        const iframe =
          rawStr.match(/<iframe[^>]+src=["']([^"']+)["']/) ||
          rawStr.match(/(https?:\\?\/\\?\/[^\s"'<>]+(?:embed|play)[^\s"'<>]*)/);
        if (iframe) {
          const embedUrl = iframe[1].replace(/\\\//g, '/');
          debug.push({ embedUrl });
          try {
            const embedHtml = await fetchHtml(embedUrl, pageUrl);
            const m3u8b = embedHtml.match(/(https?:\/\/[^\s"'<>\\]+\.m3u8(?:\?[^\s"'<>\\]*)?)/);
            if (m3u8b) {
              finalUrl = m3u8b[1].replace(/\\\//g, '/');
              break;
            }
          } catch (_) {}
          // ถ้าไม่มี m3u8 ให้ return embedUrl ไปก่อน (proxy จะ handle)
          finalUrl = embedUrl;
          break;
        }
      } catch (e) {
        debug.push({ serverIdx, error: e.message });
      }
    }

    res.json({ url: finalUrl, nonce, debug });
  } catch (e) {
    res.json({ url: '', error: e.message });
  }
});

// 3) เพิ่ม endpoint debug ไว้ดู raw
app.get('/api/debug/:slug/:epId', async (req, res) => {
  const { slug, epId } = req.params;
  const pageUrl = `${BASE_URL}/${slug}/`;
  const html = await fetchHtml(pageUrl);
  const nonceMatch = html.match(/miruNonce\s*=\s*["']([^"']+)["']/);
  const nonce = nonceMatch ? nonceMatch[1] : '';
  let raw = '';
  try {
    const r = await axios.post(
      `${BASE_URL}/wp-admin/admin-ajax.php`,
      new URLSearchParams({
        action: 'miru_get_api_player_url',
        ep_id: epId,
        server_idx: '0',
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
    raw = typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
  } catch (e) {
    raw = 'ERR: ' + e.message;
  }
  res.json({ nonce, raw: raw.slice(0, 2000) });
});
