export function createMediaFetch(fetch) {
  return function mediaFetch(url, options) {
    const source = new URL(url);
    const image = source.origin === 'https://cdn.bsky.app'
      && /^\/img\/[^/]+\/plain\/(did:plc:[a-z2-7]{24})\/(b[a-z2-7]+)(?:@(?:jpeg|png|webp))?$/.exec(source.pathname);
    if (!image) return fetch(url, options);

    const [, did, cid] = image;
    // The image CDN lacks CORS. AppView serves the blob and can forward redirects from approved hosts.
    return fetch(`https://public.api.bsky.app/blob/${did}/${cid}`, { ...options, redirect: 'follow' });
  };
}
