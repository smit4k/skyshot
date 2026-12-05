import { loadSkyshot } from './skyshot/web.mjs';

let hasRequest = false;
const ready = loadSkyshot({ lazy: true });
ready.then(async skyshot => {
  // Exercise the default layout and PNG encoder while the visitor enters a link.
  const sample = {
    author: { displayName: 'Skyshot Demo', handle: 'skyshot.example' },
    record: { text: 'The quick brown fox jumps over the lazy dog.', createdAt: '2025-03-04T12:30:00Z' },
    replyCount: 14, repostCount: 123, likeCount: 3456, quoteCount: 3, bookmarkCount: 12,
  };
  skyshot.render(sample);
  if (hasRequest) return;

  const avatar = './warmup/avatar.jpg';
  const thumb = './warmup/tiles.png';
  const assets = new Map(await Promise.all([avatar, thumb].map(async path => {
    const response = await fetch(path);
    if (!response.ok) throw new Error('Could not load warmup asset');
    return [path, new Uint8Array(await response.arrayBuffer())];
  })));
  if (hasRequest) return;

  skyshot.render({
    post: {
      ...sample,
      author: { ...sample.author, avatar },
      embed: { $type: 'app.bsky.embed.images#view', images: [{ thumb, aspectRatio: { width: 48, height: 32 } }] },
    },
    assets,
  });
}, () => self.postMessage({ preloadFailed: true })).catch(() => {});

let resolved;
let currentLink;
let currentProfileWidth;

self.onmessage = async ({ data: { link, kind, options } }) => {
  hasRequest = true;
  try {
    const skyshot = await ready;
    const profileWidth = kind === 'profile' ? options.width : undefined;
    if (link !== currentLink || profileWidth !== currentProfileWidth) {
      self.postMessage({ status: `Fetching ${kind}…` });
      resolved = kind === 'profile' ? await skyshot.resolveProfile(link, options) : await skyshot.resolve(link, options);
      currentLink = link;
      currentProfileWidth = profileWidth;
    }
    self.postMessage({ status: 'Rendering image…' });
    const started = performance.now();
    const result = kind === 'profile' ? skyshot.renderProfile(resolved, options) : skyshot.render(resolved, options);
    const renderMs = performance.now() - started;
    self.postMessage({ ...result, renderMs, kind, cssWidth: options.width }, [result.png.buffer]);
  } catch (error) {
    self.postMessage({ error: `Could not render this ${kind}. ${error.message || 'Please try again.'}` });
  }
};
