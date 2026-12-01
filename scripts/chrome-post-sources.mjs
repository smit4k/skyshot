// id, public post path, viewport width, theme
export const posts = [
  ['text', 'zed.dev/3n37b2auidu25', 390, 'light'],
  ['reply', 'bsky.app/3n2ozugncr22j', 1400, 'light'],
  ['image', 'bsky.app/3n2m24be4e223', 390, 'light'],
  ['grid', 'jp.bsky.app/3n3aykbp7p222', 390, 'dark'],
  ['gallery', 'jerilryan.bsky.social/3mz263w23ik2f', 390, 'light'],
  ['portrait-video', 'bsky.app/3n2opitxdyc2j', 390, 'light'],
  ['link-card', 'atproto.com/3n3mvvswphc2d', 1400, 'light'],
  ['quote', 'jp.bsky.app/3mp5ngjt3dc2q', 390, 'dim'],
  ['quote-with-media', 'jp.bsky.app/3n2aevcansk23', 390, 'light'],
  ['quote-unavailable', 'kevincollier.bsky.social/3lxhowouil22q', 390, 'light'],
  ['logged-out-quote', 'mnemosy.bsky.social/3n2blsmo2vs26', 390, 'light'],
  ['mixed-script', 'jp.bsky.app/3n2ztvxrfcc24', 390, 'light'],
  ['narrow-links', 'atproto.com/3n2lvp7xtbk2r', 280, 'light'],
];


export function assetKey(url) {
  return url.replace(/\/img\/[^/]+\//, '/img/').replace(/@\w+$/, '')
    .replace('https://video.cdn.bsky.app/hls/', 'https://video.bsky.app/watch/');
}
