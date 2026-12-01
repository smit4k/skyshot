import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { openChrome } from './chrome.mjs';
import { assetKey, posts } from './chrome-post-sources.mjs';

const output = resolve(process.argv[2] ?? 'target/chrome-post-capture');
const selected = process.argv.slice(3);
const scale = 2;
const height = 1100;
const timeZone = 'UTC';
const locale = 'en-US';
const snapshotAt = new Date(process.env.SKYSHOT_CAPTURE_AT ?? Date.now()).toISOString();
const clock = Date.parse(snapshotAt);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const chrome = await openChrome();
const cases = [];
const skipped = [];
const requests = new Map();
const imageRequests = new Map();
chrome.on('Network.responseReceived', ({ requestId, response }, session) => {
  if (response.url.startsWith('https://public.api.bsky.app/xrpc/app.bsky.unspecced.getPostThreadV2?')) {
    requests.set(session, requestId);
  } else if ((response.mimeType.startsWith('image/') || response.url.endsWith('/thumbnail.jpg')) && /^https:\/\/(cdn|video(?:\.cdn)?)\.bsky\.app\//.test(response.url)) {
    imageRequests.get(session)?.set(response.url, { requestId, mime: response.mimeType });
  }
});
const { send } = chrome;

try {
  const version = await send('Browser.getVersion');
  await mkdir(join(output, 'assets'), { recursive: true });
  for (const [id, path, width, theme] of posts.filter(([id]) => !selected.length || selected.includes(id))) {
    const [actor, rkey] = path.split('/');
    const url = `https://bsky.app/profile/${actor}/post/${rkey}`;
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const call = (method, params) => send(method, params, sessionId);
    const imageResponses = new Map();
    imageRequests.set(sessionId, imageResponses);
    try {
      await call('Page.enable');
      await call('Network.enable');
      await call('Network.setCacheDisabled', { cacheDisabled: true });
      await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
      await call('Emulation.setTimezoneOverride', { timezoneId: timeZone });
      await call('Emulation.setLocaleOverride', { locale });
      await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme === 'light' ? 'light' : 'dark' }] });
      await call('Page.addScriptToEvaluateOnNewDocument', { source: `
        if (location.origin === 'https://bsky.app') {
          const theme = ${JSON.stringify(theme)};
          localStorage.setItem('ALF_THEME', theme);
          localStorage.setItem('BSKY_STORAGE', JSON.stringify({
            colorMode: theme === 'light' ? 'light' : 'dark', darkTheme: theme === 'dark' ? 'dark' : 'dim',
            session: { accounts: [] }, reminders: {},
            languagePrefs: { primaryLanguage: 'en', contentLanguages: [], postLanguage: 'en', postLanguageHistory: ['en'], appLanguage: 'en' },
            requireAltTextEnabled: false, invites: { copiedInvites: [] }, onboarding: { step: 'Home' },
            mutedThreads: [], disableAutoplay: true,
          }));
          const now = ${clock};
          Date = new Proxy(Date, {
            apply: NativeDate => new NativeDate(now).toString(),
            construct: (NativeDate, args, NewTarget) => Reflect.construct(NativeDate, args.length ? args : [now], NewTarget),
            get: (NativeDate, key) => key === 'now' ? () => now : Reflect.get(NativeDate, key),
          });
        }`
      });
      await call('Page.navigate', { url });
      const snapshot = await evaluate(call, capture, { url, actor });
      const requestId = requests.get(sessionId);
      assert.ok(requestId, 'The page did not load an AppView thread');
      const payload = await call('Network.getResponseBody', { requestId });
      const { thread } = JSON.parse(payload.base64Encoded ? Buffer.from(payload.body, 'base64') : payload.body);
      const row = thread.find(item => item.depth === 0 && item.uri.endsWith('/' + rkey));
      assert.ok(row?.value.post, 'No matching AppView PostView');
      const post = redactRestricted(toThread(row, thread));
      if (id === 'portrait-video') {
        assert.ok(snapshot.images.some(image => image.url === row.value.post.embed.thumbnail), 'Video poster is absent');
        assert.doesNotMatch(snapshot.text, /error occurred while loading the video/i, 'Chrome showed the video error state');
      }
      if (id === 'logged-out-quote') {
        assert.match(snapshot.text, /Sign-in\s+Required/, 'Restricted quote did not show a logged-out notice');
      }
      const assets = {};
      const downloaded = new Map();
      for (const source of mediaUrls(post.thread.post)) {
        const browserSource = snapshot.images.find(image => assetKey(image.url) === assetKey(source))?.url;
        if (!browserSource) continue;
        if (downloaded.has(browserSource)) {
          assets[source] = downloaded.get(browserSource);
          continue;
        }
        const videoCdn = browserSource.startsWith('https://video.bsky.app/watch/')
          ? browserSource.replace('https://video.bsky.app/watch/', 'https://video.cdn.bsky.app/hls/')
          : null;
        const response = imageResponses.get(browserSource) ?? imageResponses.get(videoCdn);
        let bytes;
        let mime = response?.mime;
        if (response) {
          const body = await call('Network.getResponseBody', { requestId: response.requestId });
          assert.ok(body.base64Encoded, 'Expected a binary media response');
          bytes = Buffer.from(body.body, 'base64');
        } else {
          // shortcut: Chrome may reuse the poster through the video pipeline without an image response, use the fixed video CDN route.
          assert.ok(videoCdn, `Chrome did not load ${browserSource}`);
          const poster = await fetch(videoCdn, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
          assert.ok(poster.ok, `Video poster: HTTP ${poster.status}`);
          mime = poster.headers.get('content-type');
          bytes = Buffer.from(await poster.arrayBuffer());
        }
        const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[mime];
        assert.ok(ext, `Unsupported media format: ${mime}`);
        assert.ok(bytes.length > 0 && bytes.length <= 8 * 1024 * 1024, 'Media outside renderer byte limit');
        const file = `assets/${hash(bytes)}.${ext}`;
        await writeFile(join(output, file), bytes);
        downloaded.set(browserSource, file);
        assets[source] = file;
      }
      const { data } = await call('Page.captureScreenshot', { clip: snapshot.clip, format: 'png', captureBeyondViewport: true });
      const reference = `${id}.png`;
      const fixture = `${id}.json`;
      await writeFile(join(output, reference), Buffer.from(data, 'base64'));
      await writeFile(join(output, fixture), JSON.stringify({ post, assets }, null, 2) + '\n');
      const { clip, scripts, stylesheets, fonts, ...dom } = snapshot;
      cases.push({
        id, url, fixture, reference,
        options: { width: clip.width, scale, theme, timeZone, hour12: true },
        viewport: { width, height },
        client: { scripts, stylesheets }, fonts, dom,
      });
      console.log(`${id}: ${clip.width}×${clip.height}, ${Object.keys(assets).length} assets`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : JSON.stringify(error);
      skipped.push({ id, url, reason });
      console.error(`${id}: ${reason}`);
    } finally {
      await send('Target.closeTarget', { targetId });
      requests.delete(sessionId);
      imageRequests.delete(sessionId);
    }
  }
  assert.ok(cases.length + skipped.length > 0, 'No source posts matched');
  await writeFile(join(output, 'manifest.json'), JSON.stringify({
    snapshotAt, browser: version.product, browserRevision: version.revision, platform: process.platform, locale, cases, skipped,
  }, null, 2) + '\n');
  if (skipped.length) process.exitCode = 1;
} finally {
  await chrome.close();
}

async function evaluate(call, fn, args) {
  const { result, exceptionDetails } = await call('Runtime.evaluate', {
    expression: `(${fn})(${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true,
  });
  assert.ok(!exceptionDetails, exceptionDetails?.exception?.description ?? exceptionDetails?.text);
  return result.value;
}

function toThread(row, thread) {
  const ancestors = thread.filter(item => item.depth < 0).slice(-3);
  let parent;
  for (const item of [...ancestors, row]) {
    const { post, opThreadPostIndex, opThreadPostCount } = item.value;
    const unavailable = item.value.$type.endsWith('Blocked') ? 'blockedPost' : 'notFoundPost';
    parent = post
      ? { $type: 'app.bsky.feed.defs#threadViewPost', post, ...(parent && { parent }), opThreadPostIndex, opThreadPostCount }
      : { $type: `app.bsky.feed.defs#${unavailable}`, uri: item.uri, ...(parent && { parent }) };
  }
  return { thread: parent };
}

function redactRestricted(value) {
  if (Array.isArray(value)) return value.map(redactRestricted);
  if (!value || typeof value !== 'object') return value;
  const labels = [...(Array.isArray(value.labels) ? value.labels : []), ...(value.author?.labels ?? [])];
  if (value.$type === 'app.bsky.embed.record#viewRecord' && labels.some(label => label.val === '!no-unauthenticated' && !label.neg)) {
    return { $type: value.$type, labels: [{ val: '!no-unauthenticated' }] };
  }
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, redactRestricted(child)]));
}

function mediaUrls(post) {
  const urls = new Set();
  function visit(value) {
    if (typeof value === 'string' && /^https:\/\/(cdn|video)\.bsky\.app\//.test(value) && !value.includes('/feed_fullsize/')) urls.add(value);
    else if (value && typeof value === 'object') for (const child of Object.values(value)) visit(child);
  }
  visit(post);
  return urls;
}

async function capture({ url, actor }) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const selector = `[data-testid="postThreadItem-by-${actor}"]`;
  const find = () => [...document.querySelectorAll(selector)]
    .find(node => node.style.paddingLeft === '16px' && node.style.paddingRight === '16px');
  let root;
  for (let i = 0; i < 100 && !(location.href === url && (root = find())); i++) await wait(100);
  if (!root) throw new Error(`Post detail did not load: ${document.body.innerText.slice(0, 150)}`);
  await document.fonts.ready;
  const imgs = [...root.querySelectorAll('img')].filter(img => img.getBoundingClientRect().width);
  await Promise.race([Promise.allSettled(imgs.map(img => {
    img.loading = 'eager';
    return img.decode();
  })), wait(4000)]);
  await wait(350);

  const frame = root.getBoundingClientRect();
  const clip = {
    x: Math.round(frame.x + scrollX), y: Math.round(frame.y + scrollY),
    width: Math.round(frame.width), height: Math.round(frame.height), scale: 1,
  };
  const bounds = element => {
    let { left, top, right, bottom } = frame;
    for (let node = element; node && node !== root; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.visibility === 'hidden' || Number(style.opacity) === 0
          || (style.clip !== 'auto' && node.clientWidth <= 1)) return null;
      const rect = node.getBoundingClientRect();
      if (style.overflowX !== 'visible') {
        left = Math.max(left, rect.left);
        right = Math.min(right, rect.right);
      }
      if (style.overflowY !== 'visible') {
        top = Math.max(top, rect.top);
        bottom = Math.min(bottom, rect.bottom);
      }
    }
    return { left, top, right, bottom };
  };
  const box = element => {
    const limits = bounds(element.parentElement);
    if (!limits) return { x: 0, y: 0, w: 0, h: 0 };
    const r = element.getBoundingClientRect();
    const left = Math.max(r.left, limits.left);
    const top = Math.max(r.top, limits.top);
    return {
      x: left - frame.left, y: top - frame.top,
      w: Math.max(0, Math.min(r.right, limits.right) - left),
      h: Math.max(0, Math.min(r.bottom, limits.bottom) - top),
    };
  };
  const body = root.querySelector('[data-word-wrap]');
  const lines = [];
  const text = [];
  const bodyTop = body?.getBoundingClientRect().top;
  const lineHeight = body && parseFloat(getComputedStyle(body).lineHeight);
  const range = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const splitter = new Intl.Segmenter('en-US', { granularity: 'grapheme' });
  for (let node; (node = walker.nextNode());) {
    if (!node.data.trim()) continue;
    const limits = bounds(node.parentElement);
    if (!limits) continue;
    let visible = '';
    for (const { segment, index } of splitter.segment(node.data)) {
      if (segment.includes('\n')) continue;
      range.setStart(node, index);
      range.setEnd(node, index + segment.length);
      const rect = range.getBoundingClientRect();
      if (!rect.height || !rect.width || rect.right <= limits.left || rect.left >= limits.right) continue;
      const center = (rect.top + rect.bottom) / 2;
      if (center <= limits.top || center >= limits.bottom) continue;
      visible += segment;
      if (body?.contains(node)) {
        const line = Math.max(0, Math.floor((center - bodyTop) / lineHeight));
        lines[line] = (lines[line] ?? '') + segment;
      }
    }
    if (visible.trim()) text.push(visible.trim());
  }
  const images = [...root.querySelectorAll('img, video[poster], [style*="thumbnail.jpg"]')].map(image => ({
    url: image.tagName === 'IMG' ? image.currentSrc : image.poster
      ?? image.style.backgroundImage.match(/^url\("(https:.*)"\)$/)?.[1],
    ...box(image),
  })).filter(image => image.url?.startsWith('https://') && image.w > 0 && image.h > 0);
  const video = root.querySelector('video');
  if (video && (!video.paused || video.currentTime !== 0)) throw new Error('The video played before capture');
  const posters = new Set();
  const visibleImages = images.filter(({ url }) => {
    if (!url.includes('/thumbnail.jpg')) return true;
    if (posters.has(url)) return false;
    posters.add(url);
    return true;
  });
  return {
    clip,
    frame: { w: clip.width, h: clip.height },
    text: text.join('\n'),
    body: body && { box: box(body), lines: Array.from(lines, line => line?.trimEnd() ?? '') },
    images: visibleImages,
    scripts: [...document.scripts].map(script => script.src).filter(src => src.startsWith('https://web-cdn.bsky.app/')),
    stylesheets: [...document.styleSheets].map(sheet => sheet.href).filter(href => href?.startsWith('https://web-cdn.bsky.app/')),
    fonts: performance.getEntriesByType('resource').map(entry => entry.name).filter(name => /\.woff2?$/.test(name)),
  };
}
