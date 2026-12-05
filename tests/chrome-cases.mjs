export const widths = [96, 120, 160, 200, 248, 280, 320, 358, 390, 480, 568, 600, 768, 968];
export const sizes = [13.1, 15, 16.9];
export const authorCases = [
  { name: 'unverified', verification: null },
  { name: 'invalid', verification: { verifiedStatus: 'invalid', trustedVerifierStatus: 'invalid' } },
  { name: 'unknown', verification: { verifiedStatus: 'unknown' } },
  { name: 'verified', verification: { verifiedStatus: 'valid' } },
  { name: 'verifier', verification: { trustedVerifierStatus: 'valid' } },
  { name: 'both', verification: { verifiedStatus: 'valid', trustedVerifierStatus: 'valid' } },
  { name: 'long', displayName: 'A very long verified display name '.repeat(20), verification: { verifiedStatus: 'valid' } },
  { name: 'no-name', displayName: '', verification: { verifiedStatus: 'valid' } },
  { name: 'blank-name', displayName: '  ', verification: { verifiedStatus: 'valid' } },
];
export const cases = [
  'Hello, Bluesky! This is a simple post with a few links.',
  'Read https://bsky.app and https://example.com/a/long/path?query=value#section today.',
  'bsky.app example.com/path @alice.bsky.social #Bluesky #東京',
  'AVATAR To WA Yo office ffi ffl fi fl efficient affinity',
  'A verylongunbrokentokenwithoutanyspacesatallthatmustwrapwithinitscontainer.',
  'one two three four five six seven eight nine ten eleven twelve',
  '1 reply · 123 reposts · 3.4K likes · 42 saves',
  '12:30 PM · Mar 4, 2025 — Archived from Jan 1, 2024',
  'Café naïve coöperate résumé ﬁancée Café é å',
  '“Hello”—she said… (really?) [yes!] {maybe} / back\\slash',
  'first line\nsecond line\nthird line',
  'paragraph one\n\nparagraph three',
  'tabs\tbetween\twords and  repeated   spaces',
  'leading and trailing spaces   ',
  'non\u00a0breaking\u00a0spaces and thin\u2009space',
  'zero\u200bwidth\u200bspaces and soft\u00adhyphenation',
  'مرحبا بالعالم هذا منشور باللغة العربية لاختبار التفاف النص',
  'العربية مع English 123 (test) وروابط https://bsky.app',
  'שלום עולם זה פוסט בעברית לבדיקת שבירת שורות',
  'עברית English 123 (test) https://bsky.app סוף',
  '中文排版测试：你好，世界！这是一个包含标点符号的帖子。',
  '日本語の改行テストです。「こんにちは、世界！」よろしくお願いします。',
  '한국어 줄 바꿈 테스트입니다. 안녕하세요 세계! 긴 문장도 표시합니다.',
  'English 中文 日本語 한국어 mixed scripts and punctuation (你好).',
  'Привет, мир! Это проверка переноса строк в сообщении.',
  'Γεια σου κόσμε! Δοκιμή αναδίπλωσης κειμένου.',
  'नमस्ते दुनिया यह पंक्ति विभाजन की जाँच है',
  'สวัสดีชาวโลก ทดสอบการตัดบรรทัดภาษาไทย',
  'Hello 👋🏽 Bluesky 🦋 with 👩‍💻 and 🏳️‍🌈 emoji inline.',
  '👋🏽 👩‍💻 🏳️‍🌈 🇺🇸 🇯🇵 1️⃣ ❤️ ☀️ 🦋',
  'Math: ∑ ∞ ∫ √ ≠ ≤ ≥ × ÷ → ← ↔ ∀ ∃ ∈ ℝ',
  'Emoji punctuation: (👩‍💻), [🦋]! © 2026 ™ registered ®',
];

const demoStats = ['123 reposts', '3 quotes', '3.4K likes', '12 saves'];
const withDemoStats = new Set([1, 10, 18, 28]);
const richText = '🦋 See https://example.org/articles/one, @alice.bsky.social and #Skyshot.';
const encoder = new TextEncoder();
const facet = (text, feature) => {
  const start = richText.indexOf(text);
  const byteStart = encoder.encode(richText.slice(0, start)).length;
  return { index: { byteStart, byteEnd: byteStart + encoder.encode(text).length }, features: [feature] };
};

export const cardCases = [
  ...cases.map((text, id) => ({ id, text, emojiOnly: id === 29, ...(withDemoStats.has(id) ? { stats: demoStats } : {}) })),
  {
    id: 'facets',
    text: richText,
    visibleParts: ['🦋 See ', { link: 'example.org/articles/one' }, ', ', { link: '@alice.bsky.social' }, ' and ', { link: '#Skyshot' }, '.'],
    facets: [
      facet('https://example.org/articles/one', { $type: 'app.bsky.richtext.facet#link', uri: 'https://example.org/articles/one' }),
      facet('@alice.bsky.social', { $type: 'app.bsky.richtext.facet#mention', did: 'did:plc:alice' }),
      facet('#Skyshot', { $type: 'app.bsky.richtext.facet#tag', tag: 'Skyshot' }),
    ],
  },
  { id: 'zero-stats', text: 'A post with counters set to zero.', counts: { replyCount: 0, repostCount: 0, quoteCount: 0, likeCount: 0, bookmarkCount: 0 } },
  { id: 'singular-stats', text: 'One of each kind of engagement.', counts: { replyCount: 1, repostCount: 1, quoteCount: 1, likeCount: 1, bookmarkCount: 1 }, stats: ['1 repost', '1 quote', '1 like', '1 save'] },
  { id: 'wrapped-stats', text: 'Engagement counts large enough to wrap.', counts: { replyCount: 999, repostCount: 999_000, quoteCount: 999_000, likeCount: 999_000, bookmarkCount: 999_000 }, stats: ['999K reposts', '999K quotes', '999K likes', '999K saves'] },
  { id: 'quotes-disabled', text: 'Quotes are disabled by the author.', counts: { replyCount: 1, repostCount: 1, quoteCount: 3, likeCount: 1, bookmarkCount: 1 }, viewer: { embeddingDisabled: true }, stats: ['1 repost', '1 like', '1 save'] },
];
