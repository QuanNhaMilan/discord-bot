// ==UserScript==
// @name         X/Twitter Tweet Archiver to Cloudflare KV
// @namespace    x-tweet-kv-archiver
// @version      1.6
// @description  Archives posts to Cloudflare Worker KV, tracks list members, and adds a green outline to their avatars
// @match        https://x.com/*
// @match        https://twitter.com/*
// @grant        GM.xmlHttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.registerMenuCommand
// @connect      *
// ==/UserScript==

(async function () {
  'use strict';

  const SYNC_COOLDOWN_MS = 15_000;
  const MAX_LOG_ENTRIES = 100;
  const AVATAR_PREFIX = 'UserAvatar-Container-';
  const RESERVED = new Set([
    'home', 'explore', 'notifications', 'messages', 'i', 'settings', 'bookmarks',
    'compose', 'search', 'login', 'signup', 'tos', 'privacy', 'intent', 'share',
  ]);

  // tweetId -> timestamp (ms) of last verified/saved KV existence
  let archivedMap = await GM.getValue('archived_tweets', {});
  if (!archivedMap || typeof archivedMap !== 'object') archivedMap = {};

  // handle (lowercase) -> true if user is in any of your lists
  let listMembers = await GM.getValue('list_members', {});
  if (!listMembers || typeof listMembers !== 'object') listMembers = {};

  // tweetId -> timestamp (ms) of last HEAD check in this tab
  const lastHeadCheck = new Map();

  // The avatar's <img> lives inside a wrapper with overflow:hidden, so a box-shadow
  // on the <img> gets clipped. Instead we draw a ring with ::after on the wrapper.
  const style = document.createElement('style');
  style.textContent = `
    .kv-list-member-avatar {
      position: relative !important;
    }
    .kv-list-member-avatar::after {
      content: '';
      position: absolute;
      inset: 0;
      border: 3px solid #00FF00;
      border-radius: 50%;
      box-sizing: border-box;
      pointer-events: none;
      z-index: 10;
    }
  `;
  document.head.appendChild(style);

  async function logActivity(type, message) {
    const ts = new Date().toLocaleString();
    const line = `[${ts}] [${type}] ${message}`;
    console.log(`[Tweet Archiver]${line}`);

    try {
      const logs = await GM.getValue('activity_log', []);
      const next = Array.isArray(logs) ? logs : [];
      next.unshift(line);
      if (next.length > MAX_LOG_ENTRIES) next.length = MAX_LOG_ENTRIES;
      await GM.setValue('activity_log', next);
    } catch {}
  }

  async function saveArchivedMap() {
    await GM.setValue('archived_tweets', archivedMap);
  }

  async function saveListMembers() {
    await GM.setValue('list_members', listMembers);
  }

  function gmRequest(details) {
    return new Promise((resolve, reject) => {
      GM.xmlHttpRequest({
        ...details,
        onload: (res) => resolve(res),
        onerror: (err) => reject(err),
        ontimeout: () => reject(new Error('Request timed out')),
      });
    });
  }

  async function getWorkerUrl(promptIfMissing = true) {
    let workerUrl = await GM.getValue('worker_url', '');
    if (!workerUrl && promptIfMissing) {
      workerUrl = prompt('Paste your Cloudflare Worker URL (e.g. https://your-worker.example.workers.dev):');
      if (!workerUrl || !workerUrl.trim().startsWith('https://')) {
        throw new Error('Invalid or cancelled Cloudflare Worker URL');
      }
      workerUrl = workerUrl.trim().replace(/\/+$/, '');
      await GM.setValue('worker_url', workerUrl);
    }
    return workerUrl ? workerUrl.trim().replace(/\/+$/, '') : '';
  }

  async function getWorkerToken() {
    const token = await GM.getValue('worker_token', '');
    return typeof token === 'string' ? token.trim() : '';
  }

  async function buildWorkerAuthHeaders(extra = {}) {
    const headers = { ...extra };
    const token = await getWorkerToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return headers;
  }

  async function isAutoBookmarkEnabled() {
    return await GM.getValue('auto_archive_on_bookmark', true);
  }

  // ---------- Menu commands ----------

  GM.registerMenuCommand('View Activity Log', async () => {
    const logs = await GM.getValue('activity_log', []);
    if (!Array.isArray(logs) || !logs.length) {
      alert('No Tweet Archiver activity logged yet.');
      return;
    }
    alert(logs.slice(0, 25).join('\n'));
  });

  GM.registerMenuCommand('Clear Activity Log', async () => {
    await GM.setValue('activity_log', []);
    alert('Tweet Archiver activity log cleared.');
  });

  GM.registerMenuCommand('Change Cloudflare Worker URL', async () => {
    const cur = await GM.getValue('worker_url', '');
    const next = prompt('Enter Cloudflare Worker URL:', cur);
    if (next !== null && next.trim()) {
      await GM.setValue('worker_url', next.trim().replace(/\/+$/, ''));
    }
  });

  GM.registerMenuCommand('Set Cloudflare Worker API Token', async () => {
    const cur = await getWorkerToken();
    const next = prompt('Enter Cloudflare Worker API_TOKEN (leave blank to clear):', cur);
    if (next !== null) {
      await GM.setValue('worker_token', next.trim());
      alert(next.trim() ? 'Worker API token saved.' : 'Worker API token cleared.');
    }
  });

  GM.registerMenuCommand('Toggle Auto-Archive on Bookmark', async () => {
    const cur = await isAutoBookmarkEnabled();
    await GM.setValue('auto_archive_on_bookmark', !cur);
    await logActivity('CONFIG', `Auto-Archive on Bookmark set to ${!cur ? 'ON' : 'OFF'}`);
    alert(`Auto-Archive on Bookmark is now: ${!cur ? 'ON' : 'OFF'}`);
  });

  GM.registerMenuCommand('Clear List Members Cache', async () => {
    listMembers = {};
    await saveListMembers();
    alert('List members cache cleared.');
    applyListOutlines();
  });

  GM.registerMenuCommand('View List Members Cache', async () => {
    const names = Object.keys(listMembers).sort();
    alert(
      `Tracking ${names.length} users from your lists.\n\n` +
      (names.length ? names.map((n) => '@' + n).join(', ') : '(none yet)') +
      `\n\nOpen a list's "Members" page and scroll to the bottom to scrape everyone.`
    );
  });

  GM.registerMenuCommand('Add Handle to List Cache (manual)', async () => {
    const input = prompt('Handle(s) to add, comma-separated (with or without @):');
    if (!input) return;
    const handles = input.split(/[\s,]+/).map((h) => h.replace(/^@/, '').toLowerCase()).filter(Boolean);
    for (const h of handles) listMembers[h] = true;
    await saveListMembers();
    await logActivity('LIST_ADD', `Manually added ${handles.map((h) => '@' + h).join(', ')} via menu`);
    applyListOutlines();
  });

  GM.registerMenuCommand('Remove Handle from List Cache (manual)', async () => {
    const input = prompt('Handle(s) to remove, comma-separated (with or without @):');
    if (!input) return;
    const handles = input.split(/[\s,]+/).map((h) => h.replace(/^@/, '').toLowerCase()).filter(Boolean);
    for (const h of handles) delete listMembers[h];
    await saveListMembers();
    await logActivity('LIST_REMOVE', `Manually removed ${handles.map((h) => '@' + h).join(', ')} via menu`);
    applyListOutlines();
  });

  // ---------- Archive button state ----------

  function setBtnState(btn, state, customTitle) {
    if (!btn) return;
    btn.dataset.state = state;
    if (state === 'working') {
      btn.textContent = '⏳';
      btn.title = customTitle || 'Archiving tweet to KV...';
    } else if (state === 'done') {
      btn.textContent = '✅';
      btn.title = customTitle || 'Archived in KV';
    } else if (state === 'error') {
      btn.textContent = '❌';
      btn.title = customTitle || 'Archive failed — click to retry';
    } else {
      btn.textContent = '📋';
      btn.title = customTitle || 'Save tweet to Cloudflare KV';
    }
  }

  async function syncTweetKvStatus(tweetId, btn, force = false) {
    if (!archivedMap[tweetId]) {
      setBtnState(btn, 'idle');
      return;
    }

    const now = Date.now();
    const last = lastHeadCheck.get(tweetId) || 0;
    if (!force && now - last < SYNC_COOLDOWN_MS) {
      setBtnState(btn, 'done');
      return;
    }

    const workerUrl = await getWorkerUrl(false);
    if (!workerUrl) return;

    lastHeadCheck.set(tweetId, now);
    try {
      const res = await gmRequest({
        method: 'HEAD',
        url: `${workerUrl}/t/${tweetId}`,
        timeout: 5000,
      });

      if (res.status === 200) {
        if (btn && btn.dataset.state !== 'working') {
          setBtnState(btn, 'done');
        }
      } else if (res.status === 404) {
        delete archivedMap[tweetId];
        await saveArchivedMap();
        if (btn && btn.dataset.state !== 'working') {
          setBtnState(btn, 'idle', 'Used & deleted from KV — click 📋 to save another copy');
        }
        await logActivity('USED/PRUNED', `Tweet #${tweetId} was deleted from KV -> reset to 📋`);
      }
    } catch {
      // Ignore transient network errors so we don't falsely reset state
    }
  }

  // ---------- Tweet parsing ----------

  function getTweetUrlAndId(article) {
    const links = Array.from(article.querySelectorAll('a[href*="/status/"]'));
    for (const a of links) {
      if (a.closest('[data-testid="quoteTweet"]')) continue;
      if (!a.querySelector('time')) continue;
      const m = a.getAttribute('href').match(/^\/([^/]+)\/status\/(\d+)/);
      if (m) {
        return {
          handle: m[1],
          tweetId: m[2],
          originalUrl: `https://x.com/${m[1]}/status/${m[2]}`,
        };
      }
    }
    const pageMatch = location.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
    if (pageMatch) {
      return {
        handle: pageMatch[1],
        tweetId: pageMatch[2],
        originalUrl: `https://x.com/${pageMatch[1]}/status/${pageMatch[2]}`,
      };
    }
    return null;
  }

  // Author handle of the (non-quoted) tweet in this article, lowercase, no '@'
  function getAuthorHandle(article) {
    const userBlock = Array.from(article.querySelectorAll('[data-testid="User-Name"]'))
      .find((el) => !el.closest('[data-testid="quoteTweet"]'));
    if (userBlock) {
      for (const s of userBlock.querySelectorAll('span')) {
        const t = s.textContent.trim();
        if (/^@[A-Za-z0-9_]{1,15}$/.test(t)) return t.slice(1).toLowerCase();
      }
    }
    const info = getTweetUrlAndId(article);
    return info && info.handle ? info.handle.toLowerCase() : null;
  }

  function scrapeTweetDom(article, fallbackHandle) {
    let authorName = '';
    let authorHandle = fallbackHandle || '';

    const userBlock = Array.from(article.querySelectorAll('[data-testid="User-Name"]'))
      .find((el) => !el.closest('[data-testid="quoteTweet"]'));

    if (userBlock) {
      const spans = Array.from(userBlock.querySelectorAll('span'))
        .map((s) => s.textContent.trim())
        .filter(Boolean);
      const handleText = spans.find((t) => t.startsWith('@'));
      if (handleText) authorHandle = handleText.slice(1);
      const nameText = spans.find((t) => !t.startsWith('@') && t !== '·');
      if (nameText) authorName = nameText;
    }

    const textEl = Array.from(article.querySelectorAll('[data-testid="tweetText"]'))
      .find((el) => !el.closest('[data-testid="quoteTweet"]'));
    const caption = textEl ? textEl.innerText.trim() : '';

    const media = [];
    const seenUrls = new Set();

    const photoImgs = Array.from(article.querySelectorAll('[data-testid="tweetPhoto"] img'))
      .filter((img) => !img.closest('[data-testid="quoteTweet"]'));

    for (const img of photoImgs) {
      if (!img.src || !img.src.includes('pbs.twimg.com/media/')) continue;
      try {
        const u = new URL(img.src);
        u.searchParams.set('name', 'orig');
        const origUrl = u.toString();
        if (!seenUrls.has(origUrl)) {
          seenUrls.add(origUrl);
          media.push({ type: 'image', url: origUrl });
        }
      } catch {}
    }

    const videos = Array.from(article.querySelectorAll('video'))
      .filter((v) => !v.closest('[data-testid="quoteTweet"]'));
    const hasVideo = videos.length > 0;
    const posterThumbnails = videos
      .map((v) => v.getAttribute('poster'))
      .filter((p) => p && p.startsWith('https://'));

    return { authorName, authorHandle, caption, media, hasVideo, posterThumbnails };
  }

  async function fetchPublicTweetApi(handle, tweetId) {
    const endpoints = [
      `https://api.fxtwitter.com/${handle}/status/${tweetId}`,
      `https://api.vxtwitter.com/${handle}/status/${tweetId}`,
    ];

    for (const apiUrl of endpoints) {
      try {
        const res = await gmRequest({ method: 'GET', url: apiUrl, timeout: 8000 });
        if (res.status < 200 || res.status >= 300) continue;
        const json = JSON.parse(res.responseText);

        if (json.tweet) {
          const t = json.tweet;
          const mediaList = [];
          const items = (t.media && (t.media.all || [...(t.media.photos || []), ...(t.media.videos || [])])) || [];
          for (const item of items) {
            if (!item || !item.url) continue;
            const type = item.type === 'video' || item.type === 'gif' ? item.type : 'image';
            mediaList.push({ type, url: item.url });
          }
          return {
            authorName: (t.author && t.author.name) || '',
            authorHandle: (t.author && t.author.screen_name) || handle,
            caption: t.text || '',
            media: mediaList,
          };
        }

        if (Array.isArray(json.media_extended) || typeof json.text === 'string') {
          const mediaList = (json.media_extended || [])
            .filter((m) => m && m.url)
            .map((m) => ({
              type: m.type === 'video' || m.type === 'gif' ? m.type : 'image',
              url: m.url,
            }));
          return {
            authorName: json.user_name || '',
            authorHandle: json.user_screen_name || handle,
            caption: json.text || '',
            media: mediaList,
          };
        }
      } catch {}
    }
    return null;
  }

  function guessFilenameAndMime(mediaUrl, type) {
    try {
      const u = new URL(mediaUrl);
      const format = u.searchParams.get('format');
      const base = u.pathname.split('/').pop() || 'media';
      let ext = format || (base.includes('.') ? base.split('.').pop().toLowerCase() : '');
      if (!ext) ext = type === 'video' || type === 'gif' ? 'mp4' : 'jpg';
      const mimeMap = {
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        png: 'image/png',
        webp: 'image/webp',
        gif: 'image/gif',
        mp4: 'video/mp4',
        webm: 'video/webm',
      };
      return {
        filename: base.includes('.') ? base : `${base}.${ext}`,
        mime: mimeMap[ext] || 'application/octet-stream',
      };
    } catch {
      return {
        filename: type === 'video' ? 'video.mp4' : 'image.jpg',
        mime: type === 'video' ? 'video/mp4' : 'image/jpeg',
      };
    }
  }

  async function downloadAndUploadMedia(workerUrl, item) {
    let targetUrl = item.url;
    let res = await gmRequest({
      method: 'GET',
      url: targetUrl,
      responseType: 'arraybuffer',
      timeout: 20000,
    });

    if (res.status >= 200 && res.status < 300 && res.response.byteLength > 25 * 1024 * 1024 && item.type === 'image') {
      const u = new URL(targetUrl);
      u.searchParams.set('name', 'large');
      targetUrl = u.toString();
      res = await gmRequest({
        method: 'GET',
        url: targetUrl,
        responseType: 'arraybuffer',
        timeout: 20000,
      });
    }

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Media download failed (HTTP ${res.status})`);
    }
    if (res.response.byteLength > 25 * 1024 * 1024) {
      throw new Error('Media exceeds 25 MB Cloudflare KV limit');
    }

    const { filename, mime } = guessFilenameAndMime(targetUrl, item.type);
    const form = new FormData();
    form.append('file', new Blob([res.response], { type: mime }), filename);

    const headers = await buildWorkerAuthHeaders();
    const upRes = await fetch(`${workerUrl}/upload`, {
      method: 'POST',
      headers,
      body: form,
    });
    const uploadedUrl = (await upRes.text()).trim();
    if (!upRes.ok || !uploadedUrl.startsWith('https://')) {
      throw new Error(`KV upload error ${upRes.status}: ${uploadedUrl}`);
    }

    return { type: item.type, url: uploadedUrl };
  }

  async function archiveTweet(article, btn, trigger = 'button') {
    const info = getTweetUrlAndId(article);
    if (!info) return;

    const wasAlreadySaved = Boolean(archivedMap[info.tweetId]);
    const workerUrl = await getWorkerUrl(true);
    setBtnState(btn, 'working');

    try {
      const dom = scrapeTweetDom(article, info.handle);
      let authorName = dom.authorName;
      let authorHandle = dom.authorHandle || info.handle;
      let caption = dom.caption;
      let mediaToUpload = dom.media;

      if (dom.hasVideo || !mediaToUpload.length || article.textContent.includes('Show more')) {
        const apiData = await fetchPublicTweetApi(authorHandle, info.tweetId);
        if (apiData) {
          authorName = apiData.authorName || authorName;
          authorHandle = apiData.authorHandle || authorHandle;
          caption = apiData.caption || caption;
          if (apiData.media && apiData.media.length) {
            mediaToUpload = apiData.media;
          }
        }
      }

      if (!mediaToUpload.length && dom.posterThumbnails.length) {
        mediaToUpload = dom.posterThumbnails.map((url) => ({ type: 'image', url }));
      }

      const uploadedMedia = await Promise.all(
        mediaToUpload.slice(0, 4).map((item) => downloadAndUploadMedia(workerUrl, item))
      );

      const saveHeaders = await buildWorkerAuthHeaders({ 'Content-Type': 'application/json' });
      const saveRes = await fetch(`${workerUrl}/archive-tweet`, {
        method: 'POST',
        headers: saveHeaders,
        body: JSON.stringify({
          tweetId: info.tweetId,
          authorName,
          authorHandle,
          caption,
          originalUrl: info.originalUrl,
          media: uploadedMedia,
        }),
      });

      const archiveUrl = (await saveRes.text()).trim();
      if (!saveRes.ok || !archiveUrl.startsWith('https://')) {
        throw new Error(`Archive save error ${saveRes.status}: ${archiveUrl}`);
      }

      archivedMap[info.tweetId] = Date.now();
      lastHeadCheck.set(info.tweetId, Date.now());
      await saveArchivedMap();

      setBtnState(
        btn,
        'done',
        `Archived in KV (${uploadedMedia.length} media): ${archiveUrl}`
      );
      await logActivity(
        wasAlreadySaved ? 'RESAVE' : 'SAVE',
        `@${authorHandle} #${info.tweetId} (${uploadedMedia.length} media) via ${trigger}`
      );
    } catch (err) {
      console.error('[Tweet Archiver]', err);
      setBtnState(btn, 'error', `Archive failed: ${err.message || err}`);
      await logActivity('ERROR', `#${info.tweetId} (${trigger}): ${err.message || err}`);
    }
  }

  // ---------- List members: scraping ----------

  // Only the MEMBERS tab counts. (/followers is people who *subscribe* to the list.)
  function isListMembersPage() {
    return /^\/i\/lists\/\d+\/members\/?$/.test(location.pathname);
  }

  function handleFromUserCell(cell) {
    // 1) avatar test id: UserAvatar-Container-<handle>
    const av = cell.querySelector(`[data-testid^="${AVATAR_PREFIX}"]`);
    if (av) return av.getAttribute('data-testid').slice(AVATAR_PREFIX.length).toLowerCase();

    // 2) profile links like href="/handle"
    for (const a of cell.querySelectorAll('a[href^="/"]')) {
      const m = a.getAttribute('href').match(/^\/([A-Za-z0-9_]{1,15})$/);
      if (m && !RESERVED.has(m[1].toLowerCase())) return m[1].toLowerCase();
    }

    // 3) a span that is exactly "@handle"
    for (const s of cell.querySelectorAll('span')) {
      const t = s.textContent.trim();
      if (/^@[A-Za-z0-9_]{1,15}$/.test(t)) return t.slice(1).toLowerCase();
    }
    return null;
  }

  async function scrapeListMembersPage() {
    if (!isListMembersPage()) return;

    let added = 0;
    for (const cell of document.querySelectorAll('[data-testid="UserCell"]')) {
      const handle = handleFromUserCell(cell);
      if (handle && !listMembers[handle]) {
        listMembers[handle] = true;
        added++;
      }
    }

    if (added) {
      await saveListMembers();
      await logActivity('LIST_SYNC', `Scraped +${added} list members. Total known: ${Object.keys(listMembers).length}`);
      applyListOutlines();
    }
  }

  // ---------- List members: manual "Add/remove from Lists" tracking ----------

  // Handle of whoever's menu the user most recently opened (tweet "..." or profile "...")
  let pendingListHandle = null;

  function handleFromPath() {
    const m = location.pathname.match(/^\/([A-Za-z0-9_]{1,15})(?:\/|$)/);
    if (m && !RESERVED.has(m[1].toLowerCase())) return m[1].toLowerCase();
    return null;
  }

  // Capture phase so X's own handlers (stopPropagation, dialog unmounting) can't hide the event from us.
  document.addEventListener('click', async (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;

    // A) Tweet "..." menu -> remember that tweet's author
    const caret = target.closest('[data-testid="caret"]');
    if (caret) {
      const article = caret.closest('article');
      const h = article && getAuthorHandle(article);
      if (h) pendingListHandle = h;
      return;
    }

    // B) Profile "..." menu -> remember the profile from the URL
    if (target.closest('[data-testid="userActions"]')) {
      const h = handleFromPath();
      if (h) pendingListHandle = h;
      return;
    }

    // C) "Add/remove @handle from Lists" menu item -> the item text usually contains the handle
    const menuItem = target.closest('[role="menuitem"]');
    if (menuItem && /lists?/i.test(menuItem.textContent)) {
      const m = menuItem.textContent.match(/@([A-Za-z0-9_]{1,15})/);
      if (m) pendingListHandle = m[1].toLowerCase();
      else if (!pendingListHandle) pendingListHandle = handleFromPath();
      return;
    }

    // D) "Save" inside the "Pick a List" dialog
    const btn = target.closest('[role="button"], button');
    if (!btn || btn.textContent.trim().toLowerCase() !== 'save') return;
    const dialog = btn.closest('[role="dialog"]');
    if (!dialog || !/pick a list/i.test(dialog.textContent)) return;

    const handle = pendingListHandle || handleFromPath();
    if (!handle) {
      await logActivity('LIST_WARN', 'Saved a list change but could not work out which user it was for. Use the menu command to add manually.');
      return;
    }

    // Best effort: if the dialog exposes check states and NOTHING is checked, treat it as a removal.
    const checkable = dialog.querySelectorAll('[aria-checked]');
    const checked = dialog.querySelectorAll('[aria-checked="true"]');
    const stillInAList = checkable.length === 0 || checked.length > 0;

    if (stillInAList) {
      listMembers[handle] = true;
      await logActivity('LIST_ADD', `Added @${handle} to a list.`);
    } else {
      delete listMembers[handle];
      await logActivity('LIST_REMOVE', `@${handle} no longer in any list.`);
    }
    await saveListMembers();
    applyListOutlines();
  }, true);

  // ---------- Green outline ----------

  function applyListOutlines() {
    // Primary: any avatar container anywhere on the page (timeline, replies, quotes, profile, user cells...)
    for (const el of document.querySelectorAll(`[data-testid^="${AVATAR_PREFIX}"]`)) {
      const handle = el.getAttribute('data-testid').slice(AVATAR_PREFIX.length).toLowerCase();
      el.classList.toggle('kv-list-member-avatar', Boolean(listMembers[handle]));
    }

    // Fallback: tweet avatars without the UserAvatar-Container test id
    for (const av of document.querySelectorAll('article [data-testid="Tweet-User-Avatar"]')) {
      if (av.querySelector(`[data-testid^="${AVATAR_PREFIX}"]`)) continue; // already handled above
      if (av.closest('[data-testid="quoteTweet"]')) continue;
      const article = av.closest('article');
      const handle = article && getAuthorHandle(article);
      av.classList.toggle('kv-list-member-avatar', Boolean(handle && listMembers[handle]));
    }
  }

  // ---------- Archive buttons ----------

  function injectButtons() {
    applyListOutlines();

    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    for (const article of articles) {
      const bookmarkBtn = article.querySelector('[data-testid="bookmark"], [data-testid="removeBookmark"]');
      if (!bookmarkBtn) continue;

      const actionContainer = bookmarkBtn.parentElement;
      if (!actionContainer) continue;

      if (actionContainer.querySelector('.kv-archive-btn')) continue;

      const info = getTweetUrlAndId(article);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kv-archive-btn';
      btn.dataset.tweetId = info ? info.tweetId : '';
      btn.style.cssText =
        'background:transparent;border:none;cursor:pointer;font-size:15px;' +
        'padding:4px 6px;margin-left:2px;border-radius:9999px;line-height:1;' +
        'display:inline-flex;align-items:center;justify-content:center;opacity:0.85;';

      if (info && archivedMap[info.tweetId]) {
        setBtnState(btn, 'done');
        syncTweetKvStatus(info.tweetId, btn, false);
      } else {
        setBtnState(btn, 'idle');
      }

      btn.addEventListener('mouseenter', () => (btn.style.opacity = '1'));
      btn.addEventListener('mouseleave', () => (btn.style.opacity = '0.85'));

      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (btn.dataset.state === 'working' || btn.dataset.state === 'done') {
          return;
        }
        archiveTweet(article, btn, 'button');
      });

      actionContainer.appendChild(btn);

      if (!bookmarkBtn.dataset.kvHooked) {
        bookmarkBtn.dataset.kvHooked = '1';
        bookmarkBtn.addEventListener('click', async () => {
          if (bookmarkBtn.getAttribute('data-testid') !== 'bookmark') return;
          if (!(await isAutoBookmarkEnabled())) return;
          if (btn.dataset.state === 'working' || btn.dataset.state === 'done') return;
          archiveTweet(article, btn, 'bookmark');
        });
      }
    }
  }

  function resyncVisibleButtons() {
    const buttons = document.querySelectorAll('.kv-archive-btn[data-state="done"]');
    for (const btn of buttons) {
      const tid = btn.dataset.tweetId;
      if (tid) syncTweetKvStatus(tid, btn, true);
    }
  }

  window.addEventListener('focus', resyncVisibleButtons);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resyncVisibleButtons();
  });

  let scheduled = false;
  const observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      injectButtons();
      scrapeListMembersPage();
    });
  });

  observer.observe(document.body, { childList: true, subtree: true });

  // Initial runs
  injectButtons();
  scrapeListMembersPage();
})();