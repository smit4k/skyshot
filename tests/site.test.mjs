import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { fontNames } from '../packages/skyshot/shared.mjs';
import { createMediaFetch } from '../packages/skyshot/media-fetch.mjs';

const root = new URL('../', import.meta.url);

test('static build includes the page and the complete browser renderer', async () => {
  execFileSync(process.execPath, ['scripts/build-site.mjs'], { cwd: root });
  const html = await readFile(new URL('dist/index.html', root), 'utf8');
  assert.match(html, /<h1>Skyshot<\/h1>/);
  assert.match(html, /<form>/);
  assert.match(html, /<img id="preview"/);
  const redirect = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for (const [pathname, expected] of [
    ['/', undefined], ['/skyshot/', undefined], ['/skyshot/index.html', undefined],
    ['/skyshot', '/skyshot/?post=example#preview'],
    ['/tools/skyshot', '/tools/skyshot/?post=example#preview'],
  ]) {
    let target;
    runInNewContext(redirect, { location: {
      pathname, search: '?post=example', hash: '#preview',
      replace(url) { target = url; },
    } });
    assert.equal(target, expected, pathname);
  }
  assert.deepEqual([...html.matchAll(/name="theme" value="(.*?)"/g)].map(match => match[1]), ['light', 'dim', 'dark']);
  const size = html.match(/<details id="size-settings">([\s\S]*?)<\/details>/)?.[1];
  assert.ok(size, 'Image size controls start collapsed');
  assert.match(size, /<option value="600:2" selected>/);
  assert.match(size, /name="width" type="number" value="600" min="280" max="1000" step="1" required/);
  assert.match(size, /<select name="scale">\s*<option value="1">1×<\/option>\s*<option value="2" selected>2×<\/option>\s*<option value="3">3×<\/option>/);
  for (const path of ['style.css', 'app.mjs', 'render-worker.mjs', 'warmup/avatar.jpg', 'warmup/tiles.png', 'skyshot/media-fetch.mjs', 'skyshot/web.mjs', 'skyshot/shared.mjs', 'skyshot/generated/skyshot.js', ...fontNames.map(name => `skyshot/fonts/${name}`)]) {
    assert.ok((await readFile(new URL(`dist/${path}`, root))).length > 0, path);
  }
  const wasm = await readFile(new URL('dist/skyshot/generated/skyshot_bg.wasm', root));
  assert.deepEqual([...wasm.subarray(0, 4)], [0, 97, 115, 109]);
});

test('worker warms up silently and reports render time for the requested post only', async t => {
  const source = await readFile(new URL('site/render-worker.mjs', root), 'utf8');
  for (const scenario of ['samples ready', 'early submission', 'sample fetch failed']) await t.test(scenario, async () => {
    const post = {};
    const result = { png: new Uint8Array([1]), width: 1, height: 1, warnings: [] };
    const messages = [];
    const warmups = [];
    const renders = [];
    const sampleRequests = [];
    let now = 0;
    let fetches = 0;
    let finishSampleFetch;
    const sampleFetch = new Promise(resolve => { finishSampleFetch = resolve; });
    const self = { postMessage(data, transfer) {
      if (data.png) {
        assert.equal(transfer[0], result.png.buffer);
        assert.equal(data.png, result.png);
      }
      messages.push(data);
    } };
    runInNewContext(source.replace(/^import .*;\n/, ''), {
      self,
      performance: { now: () => now },
      fetch: async path => {
        sampleRequests.push(path);
        await sampleFetch;
        return { ok: scenario !== 'sample fetch failed', arrayBuffer: async () => new ArrayBuffer(1) };
      },
      loadSkyshot: async () => {
        now += 100;
        return {
          async resolve() { now += 200; fetches++; return post; },
          render(input, options) {
            if (options === undefined) {
              assert.match((input.post ?? input).record.text, /^[\x20-\x7e]+$/);
              if (input.assets) {
                assert.ok(input.assets.get(input.post.author.avatar).byteLength);
                assert.ok(input.assets.get(input.post.embed.images[0].thumb).byteLength);
              }
              warmups.push(input.assets ? 'images' : 'text');
              now += 1000;
              return result;
            }
            assert.equal(input, post);
            renders.push(options);
            now += options.theme === 'light' ? 2.75 : 5.75;
            return result;
          },
        };
      },
    });
    await Promise.resolve();
    assert.deepEqual(warmups, ['text']);
    assert.deepEqual(sampleRequests, ['./warmup/avatar.jpg', './warmup/tiles.png']);
    assert.deepEqual(messages, []);
    const defaultSize = { theme: 'light', width: 600, scale: 2 };
    const customSize = { theme: 'dark', width: 382, scale: 3 };
    const render = options => self.onmessage({ data: { link: 'https://bsky.app/profile/example/post/123', kind: 'post', options } });
    if (scenario === 'early submission') await render(defaultSize);
    const count = messages.length;
    finishSampleFetch();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(warmups, scenario === 'samples ready' ? ['text', 'images'] : ['text']);
    assert.equal(messages.length, count);
    if (scenario !== 'early submission') await render(defaultSize);
    await render(customSize);
    assert.deepEqual(renders, [defaultSize, customSize]);
    assert.deepEqual(messages.filter(data => data.png).map(data => [data.renderMs, data.cssWidth]), [[2.75, 600], [5.75, 382]]);
    assert.equal(fetches, 1);
  });
});

test('worker resolves profile assets again only when the link or width changes', async () => {
  const source = await readFile(new URL('site/render-worker.mjs', root), 'utf8');
  const resolutions = [];
  const renders = [];
  const link = 'https://bsky.app/profile/nasso.dev';
  const result = () => ({ png: new Uint8Array(1), width: 1, height: 1, warnings: [] });
  const self = { postMessage(data) { if (data.png) assert.equal(data.kind, 'profile'); } };
  runInNewContext(source.replace(/^import .*;\n/, ''), {
    self, performance, fetch: async () => { throw new Error('no warmup assets'); },
    loadSkyshot: async () => ({
      render: result,
      resolveProfile: async (url, options) => {
        resolutions.push([url, options]);
        return { url, width: options.width };
      },
      renderProfile: (profile, options) => {
        assert.equal(profile.width, options.width);
        renders.push([profile.url, options]);
        return result();
      },
    }),
  });
  const defaultSize = { theme: 'light', width: 600, scale: 2 };
  const alternateDpr = { theme: 'dark', width: 600, scale: 3 };
  const narrow = { ...alternateDpr, width: 382 };
  const differentLink = 'https://bsky.app/profile/bsky.app';
  const requests = [[link, defaultSize], [link, alternateDpr], [link, narrow], [differentLink, narrow]];
  for (const [link, options] of requests) await self.onmessage({ data: { link, kind: 'profile', options } });
  assert.deepEqual(renders, requests);
  assert.deepEqual(resolutions, [[link, defaultSize], [link, narrow], [differentLink, narrow]]);
});

test('browser media uses a verified first-party PDS and retains fetch safeguards', async t => {
  const did = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
  const endpoint = 'https://puffball.us-east.host.bsky.network';
  const options = { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(8000) };
  const requests = [];
  const mediaFetch = createMediaFetch((url, opts) => fetch(url, opts));
  t.mock.method(globalThis, 'fetch', async (url, received) => {
    assert.equal(received, options);
    requests.push(url);
    return url.startsWith('https://plc.directory/')
      ? Response.json({ id: did, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: endpoint }] })
      : new Response(new Uint8Array([1, 2, 3]));
  });
  const image = `https://cdn.bsky.app/img/avatar/plain/${did}/bafkreia@jpeg`;
  assert.deepEqual([...new Uint8Array(await (await mediaFetch(image, options)).arrayBuffer())], [1, 2, 3]);
  const target = new URL(requests[1]);
  assert.equal(target.origin, endpoint);
  assert.equal(target.pathname, '/xrpc/com.atproto.sync.getBlob');
  assert.equal(target.searchParams.get('did'), did);
  assert.equal(target.searchParams.get('cid'), 'bafkreia');
  await mediaFetch(image, options);
  assert.equal(requests.length, 3, 'the verified server is reused');
  const api = 'https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread';
  await mediaFetch(api, options);
  assert.equal(requests.at(-1), api, 'API requests are unchanged');
});

test('browser media rejects untrusted hosts, mismatched identities and oversized documents', async t => {
  const did = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
  const image = `https://cdn.bsky.app/img/feed_thumbnail/plain/${did}/bafkreib`;
  let body;
  let requests = 0;
  const mediaFetch = createMediaFetch((url, opts) => fetch(url, opts));
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, `https://plc.directory/${did}`);
    requests++;
    return new Response(body);
  });
  for (const endpoint of ['https://evil.example', 'https://puffball.us-east.host.bsky.network.evil.example', 'http://puffball.us-east.host.bsky.network', 'https://user@puffball.us-east.host.bsky.network']) {
    body = JSON.stringify({ id: did, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: endpoint }] });
    await assert.rejects(mediaFetch(image), /Unsupported media host/);
  }
  body = JSON.stringify({ id: 'did:plc:cccccccccccccccccccccccc', service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://puffball.us-east.host.bsky.network' }] });
  await assert.rejects(mediaFetch(image), /Unsupported media host/);
  body = ' '.repeat(64 * 1024 + 1);
  await assert.rejects(mediaFetch(image), /Oversized identity document/);
  assert.equal(requests, 6);
});
