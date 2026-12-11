export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    const TTL_90_DAYS = 60 * 60 * 24 * 90;
    const GALLERY_ORIGIN = (env.GALLERY_ORIGIN || 'https://safebooru.org').replace(/\/+$/, '');
    const BROWSER_UA =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

    // Require Bearer token on mutating endpoints whenever API_TOKEN is configured
    function isAuthorized(req) {
      const expected = (env.API_TOKEN || '').trim();
      if (!expected) return true;
      const auth = req.headers.get('authorization') || '';
      return auth === `Bearer ${expected}`;
    }

    function unauthorizedResponse() {
      return new Response('Unauthorized', { status: 401, headers: corsHeaders });
    }

    const esc = (s) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
        .replace(/\r?\n/g, '&#10;');

    const escHtml = (s) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    function isCrawler(req) {
      const ua = (req.headers.get('user-agent') || '').toLowerCase();
      return (
        ua.includes('discordbot') ||
        ua.includes('twitterbot') ||
        ua.includes('telegrambot') ||
        ua.includes('slackbot') ||
        ua.includes('whatsapp') ||
        ua.includes('facebookexternalhit') ||
        url.searchParams.get('preview') === '1'
      );
    }

    function renderGalleryEmbedResponse(id, img, title, desc) {
      const targetUrl = `${GALLERY_ORIGIN}/index.php?page=post&s=view&id=${id}`;

      if (!isCrawler(request)) {
        return Response.redirect(targetUrl, 302);
      }

      const allowedImg =
        img.startsWith(`${url.origin}/img/`) ||
        img.startsWith('https://cdn.discordapp.com/') ||
        img.startsWith('https://media.discordapp.net/');

      const isVideo = allowedImg && /\.(mp4|webm)(\?.*)?$/i.test(img);
      const mediaTags = !allowedImg
        ? ''
        : isVideo
          ? `<meta property="og:type" content="video.other">
  <meta property="og:video" content="${esc(img)}">
  <meta property="og:video:secure_url" content="${esc(img)}">
  <meta property="og:video:type" content="${img.endsWith('.webm') ? 'video/webm' : 'video/mp4'}">`
          : `<meta property="og:type" content="website">
  <meta property="og:image" content="${esc(img)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:image" content="${esc(img)}">`;

      const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="theme-color" content="#006ffa">
  <meta property="og:site_name" content="Gallery Archive">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:url" content="${esc(targetUrl)}">
  ${mediaTags}
</head>
<body></body>
</html>`;

      return new Response(html, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'public, max-age=3600',
        },
      });
    }

    function renderTweetEmbedResponse(tweet) {
      const targetUrl =
        tweet.originalUrl ||
        `https://x.com/${tweet.authorHandle || 'i'}/status/${tweet.tweetId}`;
      const title =
        tweet.authorName && tweet.authorHandle
          ? `${tweet.authorName} (@${tweet.authorHandle})`
          : tweet.authorHandle
            ? `@${tweet.authorHandle}`
            : `Archived Post #${tweet.tweetId}`;
      const desc = (tweet.caption || '').slice(0, 350);
      const media = Array.isArray(tweet.media) ? tweet.media : [];
      const videos = media.filter((m) => m && (m.type === 'video' || m.type === 'gif') && m.url);
      const images = media.filter((m) => m && m.type === 'image' && m.url);

      if (!isCrawler(request)) {
        const mediaHtml = media
          .map((m) => {
            if (!m || !m.url) return '';
            if (m.type === 'video' || m.type === 'gif') {
              return `<video src="${escHtml(m.url)}" controls ${m.type === 'gif' ? 'autoplay loop muted' : ''} playsinline style="max-width:100%;border-radius:12px;margin-top:12px;"></video>`;
            }
            return `<a href="${escHtml(m.url)}" target="_blank" rel="noopener"><img src="${escHtml(m.url)}" style="max-width:100%;border-radius:12px;margin-top:12px;display:block;"></a>`;
          })
          .join('');

        const pageHtml = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escHtml(title)}</title>
</head>
<body style="background:#0f1419;color:#e7e9ea;font-family:system-ui,-apple-system,sans-serif;max-width:640px;margin:32px auto;padding:0 16px;line-height:1.5;">
  <div style="background:#16181c;border:1px solid #2f3336;border-radius:16px;padding:20px;">
    <div style="font-weight:700;font-size:17px;">${escHtml(tweet.authorName || tweet.authorHandle || 'Archived Post')}</div>
    ${tweet.authorHandle ? `<div style="color:#71767b;font-size:14px;">@${escHtml(tweet.authorHandle)}</div>` : ''}
    ${tweet.caption ? `<p style="white-space:pre-wrap;margin:14px 0 4px;">${escHtml(tweet.caption)}</p>` : ''}
    ${mediaHtml}
    <div style="margin-top:16px;padding-top:12px;border-top:1px solid #2f3336;">
      <a href="${escHtml(targetUrl)}" style="color:#1d9bf0;text-decoration:none;font-size:14px;">Open original link on X ↗</a>
    </div>
  </div>
</body>
</html>`;

        return new Response(pageHtml, {
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'public, max-age=3600',
          },
        });
      }

      let mediaTags = '';
      if (videos.length > 0) {
        const vidUrl = videos[0].url;
        const vidType = vidUrl.endsWith('.webm') ? 'video/webm' : 'video/mp4';
        mediaTags += `<meta property="og:type" content="video.other">
  <meta property="og:video" content="${esc(vidUrl)}">
  <meta property="og:video:secure_url" content="${esc(vidUrl)}">
  <meta property="og:video:type" content="${vidType}">`;
        for (const img of images.slice(0, 4)) {
          mediaTags += `\n  <meta property="og:image" content="${esc(img.url)}">`;
        }
      } else if (images.length > 0) {
        mediaTags += `<meta property="og:type" content="website">
  <meta name="twitter:card" content="summary_large_image">`;
        for (const img of images.slice(0, 4)) {
          mediaTags += `\n  <meta property="og:image" content="${esc(img.url)}">
  <meta name="twitter:image" content="${esc(img.url)}">`;
        }
      } else {
        mediaTags = `<meta property="og:type" content="website">`;
      }

      const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="theme-color" content="#1DA1F2">
  <meta property="og:site_name" content="X (Archived)">
  <meta property="og:title" content="${esc(title.slice(0, 256))}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:url" content="${esc(targetUrl)}">
  ${mediaTags}
</head>
<body></body>
</html>`;

      return new Response(html, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'public, max-age=3600',
        },
      });
    }

    // 1. Archive a tweet + its uploaded KV media URLs
    if (url.pathname === '/archive-tweet' && request.method === 'POST') {
      if (!isAuthorized(request)) return unauthorizedResponse();

      try {
        if (!env.IMAGES) {
          return new Response('KV namespace "IMAGES" is not bound.', {
            status: 500,
            headers: corsHeaders,
          });
        }

        const body = await request.json();
        const tweetId = String(body.tweetId || '');
        if (!/^\d+$/.test(tweetId)) {
          return new Response('Invalid tweetId', { status: 400, headers: corsHeaders });
        }

        const rawMedia = Array.isArray(body.media) ? body.media : [];
        const cleanMedia = rawMedia
          .filter((m) => m && typeof m.url === 'string' && m.url.startsWith(`${url.origin}/img/`))
          .slice(0, 4)
          .map((m) => ({
            type: m.type === 'video' || m.type === 'gif' ? m.type : 'image',
            url: m.url,
          }));

        const record = {
          tweetId,
          authorName: String(body.authorName || '').slice(0, 100),
          authorHandle: String(body.authorHandle || '').replace(/^@/, '').slice(0, 50),
          caption: String(body.caption || '').slice(0, 1000),
          originalUrl: String(body.originalUrl || `https://x.com/i/status/${tweetId}`),
          media: cleanMedia,
          savedAt: Date.now(),
        };

        await env.IMAGES.put(`tweet:${tweetId}`, JSON.stringify(record), {
          expirationTtl: TTL_90_DAYS,
        });

        console.log(`[KV][ARCHIVE] tweet=${tweetId} handle=@${record.authorHandle} media=${cleanMedia.length}`);
        return new Response(`${url.origin}/t/${tweetId}`, {
          status: 200,
          headers: { ...corsHeaders, 'content-type': 'text/plain; charset=utf-8' },
        });
      } catch (err) {
        return new Response(String(err), { status: 500, headers: corsHeaders });
      }
    }

    // 2. Serve, check, or prune archived tweet (/t/<tweetId>)
    if (url.pathname.startsWith('/t/') && (request.method === 'GET' || request.method === 'HEAD' || request.method === 'DELETE')) {
      if (request.method === 'DELETE' && !isAuthorized(request)) {
        return unauthorizedResponse();
      }

      const tweetId = url.pathname.slice('/t/'.length);
      if (!env.IMAGES || !/^\d+$/.test(tweetId)) {
        return new Response('Not found', { status: 404, headers: corsHeaders });
      }

      const tweet = await env.IMAGES.get(`tweet:${tweetId}`, 'json');
      if (!tweet) {
        return new Response('Not found', { status: 404, headers: corsHeaders });
      }

      if (request.method === 'HEAD') {
        return new Response(null, { status: 200, headers: { ...corsHeaders, 'cache-control': 'no-cache' } });
      }

      if (request.method === 'DELETE') {
        const keysToDelete = [`tweet:${tweetId}`];
        const media = Array.isArray(tweet.media) ? tweet.media : [];
        for (const m of media) {
          if (m && typeof m.url === 'string' && m.url.startsWith(`${url.origin}/img/`)) {
            const imgKey = m.url.slice(`${url.origin}/img/`.length);
            if (/^[a-z0-9-]+\.[a-z0-9]+$/i.test(imgKey)) {
              keysToDelete.push(imgKey);
            }
          }
        }

        await Promise.all(keysToDelete.map((k) => env.IMAGES.delete(k)));
        console.log(`[KV][PRUNE] tweet=${tweetId} deleted=${keysToDelete.join(',')}`);
        return new Response(JSON.stringify({ deleted: keysToDelete }), {
          status: 200,
          headers: { ...corsHeaders, 'content-type': 'application/json' },
        });
      }

      console.log(`[KV][SERVE] tweet=${tweetId} crawler=${isCrawler(request)}`);
      return renderTweetEmbedResponse(tweet);
    }

    // 3. Fast server-side ingest for gallery posts
    if (url.pathname === '/ingest' && request.method === 'POST') {
      if (!isAuthorized(request)) return unauthorizedResponse();

      try {
        if (!env.IMAGES) {
          return new Response('KV namespace "IMAGES" is not bound.', { status: 500 });
        }

        const body = await request.json();
        const id = String(body.id || '');
        const mediaUrl = String(body.mediaUrl || '');
        const sampleUrl = String(body.sampleUrl || '');
        const title = String(body.title || `Gallery Post #${id}`).slice(0, 256);
        const desc = String(body.desc || '').slice(0, 350);

        if (!/^\d+$/.test(id) || !mediaUrl.startsWith('https://')) {
          return new Response('Invalid id or mediaUrl', { status: 400 });
        }

        const fetchFromGallery = async (target) => {
          const res = await fetch(target, {
            headers: {
              Referer: `${GALLERY_ORIGIN}/`,
              'User-Agent': BROWSER_UA,
            },
          });
          if (!res.ok) return null;
          const cl = res.headers.get('content-length');
          if (cl && Number(cl) > 25 * 1024 * 1024) return null;
          const buf = await res.arrayBuffer();
          if (buf.byteLength > 25 * 1024 * 1024) return null;
          return {
            buf,
            type: res.headers.get('content-type') || 'application/octet-stream',
            sourceUrl: target,
          };
        };

        let media = await fetchFromGallery(mediaUrl);
        if (!media && sampleUrl && sampleUrl !== mediaUrl && sampleUrl.startsWith('https://')) {
          media = await fetchFromGallery(sampleUrl);
        }

        if (!media) {
          return new Response('Upstream fetch failed or exceeded 25MB', { status: 502 });
        }

        const rawExt = (media.sourceUrl.split('/').pop() || 'image.jpg').split('?')[0].split('.').pop() || 'jpg';
        const ext = rawExt.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';
        const imgKey = `${crypto.randomUUID()}.${ext}`;
        const shortId = crypto.randomUUID().replace(/-/g, '').slice(0, 10);

        const imgUrl = `${url.origin}/img/${imgKey}`;
        await Promise.all([
          env.IMAGES.put(imgKey, media.buf, {
            metadata: { contentType: media.type },
            expirationTtl: TTL_90_DAYS,
          }),
          env.IMAGES.put(
            `embed:${shortId}`,
            JSON.stringify({ id, img: imgUrl, title, desc }),
            { expirationTtl: TTL_90_DAYS }
          ),
        ]);

        return new Response(`${url.origin}/e/${shortId}`, {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        });
      } catch (err) {
        return new Response(String(err), { status: 500 });
      }
    }

    // 4. Fast server-side ingest for !relay Discord attachments
    if (url.pathname === '/ingest-media' && request.method === 'POST') {
      if (!isAuthorized(request)) return unauthorizedResponse();

      try {
        if (!env.IMAGES) {
          return new Response('KV namespace "IMAGES" is not bound.', { status: 500 });
        }

        const body = await request.json();
        const mediaUrl = String(body.mediaUrl || '');
        const filename = String(body.filename || 'file.bin');
        const contentType = String(body.contentType || '');

        if (!mediaUrl.startsWith('https://')) {
          return new Response('Invalid mediaUrl', { status: 400 });
        }

        const res = await fetch(mediaUrl, {
          headers: { 'User-Agent': BROWSER_UA },
        });
        if (!res.ok) {
          return new Response(`Upstream HTTP ${res.status}`, { status: 502 });
        }

        const cl = res.headers.get('content-length');
        if (cl && Number(cl) > 25 * 1024 * 1024) {
          return new Response('File exceeds 25 MB KV limit', { status: 413 });
        }

        const buf = await res.arrayBuffer();
        if (buf.byteLength > 25 * 1024 * 1024) {
          return new Response('File exceeds 25 MB KV limit', { status: 413 });
        }

        const rawExt = filename.split('?')[0].split('.').pop() || 'bin';
        const ext = rawExt.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
        const key = `${crypto.randomUUID()}.${ext}`;
        const mime = contentType || res.headers.get('content-type') || 'application/octet-stream';

        await env.IMAGES.put(key, buf, {
          metadata: { contentType: mime },
          expirationTtl: TTL_90_DAYS,
        });

        return new Response(`${url.origin}/img/${key}`, {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        });
      } catch (err) {
        return new Response(String(err), { status: 500 });
      }
    }

    // 5. Store uploaded image directly in Cloudflare KV (multipart upload fallback)
    if (url.pathname === '/upload' && request.method === 'POST') {
      if (!isAuthorized(request)) return unauthorizedResponse();

      try {
        if (!env.IMAGES) {
          return new Response('KV namespace "IMAGES" is not bound to this Worker yet.', {
            status: 500,
            headers: corsHeaders,
          });
        }

        const inForm = await request.formData();
        const file = inForm.get('file');
        if (!file || typeof file === 'string') {
          return new Response('Missing file', { status: 400, headers: corsHeaders });
        }

        const buf = await file.arrayBuffer();
        if (buf.byteLength > 25 * 1024 * 1024) {
          return new Response('File exceeds 25 MB KV limit', {
            status: 413,
            headers: corsHeaders,
          });
        }

        const rawExt = (file.name || 'image.jpg').split('.').pop() || 'jpg';
        const ext = rawExt.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';
        const key = `${crypto.randomUUID()}.${ext}`;
        const imgUrl = `${url.origin}/img/${key}`;

        const postId = inForm.get('id');
        if (postId && /^\d+$/.test(String(postId))) {
          const shortId = crypto.randomUUID().replace(/-/g, '').slice(0, 10);
          const title = String(inForm.get('t') || `Gallery Post #${postId}`).slice(0, 256);
          const desc = String(inForm.get('d') || '').slice(0, 350);

          await Promise.all([
            env.IMAGES.put(key, buf, {
              metadata: { contentType: file.type || 'application/octet-stream' },
              expirationTtl: TTL_90_DAYS,
            }),
            env.IMAGES.put(
              `embed:${shortId}`,
              JSON.stringify({ id: String(postId), img: imgUrl, title, desc }),
              { expirationTtl: TTL_90_DAYS }
            ),
          ]);

          return new Response(`${url.origin}/e/${shortId}`, {
            status: 200,
            headers: { ...corsHeaders, 'content-type': 'text/plain; charset=utf-8' },
          });
        }

        await env.IMAGES.put(key, buf, {
          metadata: { contentType: file.type || 'application/octet-stream' },
          expirationTtl: TTL_90_DAYS,
        });

        return new Response(imgUrl, {
          status: 200,
          headers: { ...corsHeaders, 'content-type': 'text/plain; charset=utf-8' },
        });
      } catch (err) {
        return new Response(String(err), { status: 500, headers: corsHeaders });
      }
    }

    // 6. Serve stored image/media from KV
    if (url.pathname.startsWith('/img/') && request.method === 'GET') {
      const key = url.pathname.slice('/img/'.length);
      if (!env.IMAGES || !/^[a-z0-9-]+\.[a-z0-9]+$/i.test(key)) {
        return new Response('Not found', { status: 404 });
      }

      const { value, metadata } = await env.IMAGES.getWithMetadata(key, 'arrayBuffer');
      if (!value) {
        return new Response('Not found', { status: 404 });
      }

      return new Response(value, {
        headers: {
          'content-type': (metadata && metadata.contentType) || 'application/octet-stream',
          'content-length': String(value.byteLength),
          'cache-control': 'public, max-age=31536000, immutable',
        },
      });
    }

    // 7. Short gallery embed card route (/e/<shortId>)
    if (url.pathname.startsWith('/e/') && request.method === 'GET') {
      const shortId = url.pathname.slice('/e/'.length);
      if (!env.IMAGES || !/^[a-z0-9]+$/i.test(shortId)) {
        return new Response('Not found', { status: 404 });
      }

      const data = await env.IMAGES.get(`embed:${shortId}`, 'json');
      if (!data) {
        return new Response('Not found', { status: 404 });
      }

      return renderGalleryEmbedResponse(data.id, data.img, data.title, data.desc || '');
    }

    // 8. Legacy query-param gallery embed card handler
    const id = url.searchParams.get('id') || '';
    const img = url.searchParams.get('img') || '';
    const title = (url.searchParams.get('t') || `Gallery Post #${id}`).slice(0, 256);
    const desc = (url.searchParams.get('d') || '').slice(0, 350);

    if (!/^\d+$/.test(id)) {
      return new Response('Missing or invalid post id.', { status: 400 });
    }

    return renderGalleryEmbedResponse(id, img, title, desc);
  },
};