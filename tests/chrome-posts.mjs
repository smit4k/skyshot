import init, { Renderer } from '/target/chrome/skyshot.js';
import { fontNamesFor } from '/packages/skyshot/shared.mjs';
import { assetKey } from '../scripts/chrome-post-sources.mjs';

const segmenter = new Intl.Segmenter('en-US', { granularity: 'grapheme' });
const compact = text => text.normalize('NFC').replace(/[\s\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '');
const graphemes = text => Array.from(segmenter.segment(compact(text)), ({ segment }) => segment);

function edits(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (const [i, item] of a.entries()) {
    const next = [i + 1];
    for (const [j, other] of b.entries()) {
      next.push(Math.min(next[j] + 1, row[j + 1] + 1, row[j] + Number(item !== other)));
    }
    row = next;
  }
  return row[b.length];
}

function geometry(dom, scene, width) {
  const reference = { frame: dom.frame };
  const actual = { frame: { w: width, h: scene.height } };
  if (dom.body) reference.body = dom.body.box;
  if (scene.body) actual.body = scene.body.box;
  const images = scene.boxes.filter(box => box.url);
  for (const [i, item] of dom.images.entries()) {
    const name = `image ${i + 1}`;
    reference[name] = item;
    const index = images.findIndex(image => assetKey(image.url) === assetKey(item.url));
    if (index !== -1) actual[name] = images.splice(index, 1)[0];
  }
  for (const [i, image] of images.entries()) actual[`extra image ${i + 1}`] = image;
  return Object.fromEntries(Array.from(new Set([...Object.keys(reference), ...Object.keys(actual)]), name => {
    const before = reference[name] ?? null;
    const after = actual[name] ?? null;
    const delta = before && after
      ? Math.max(...['x', 'y', 'w', 'h'].map(key => Math.abs((before[key] ?? 0) - (after[key] ?? 0))))
      : Math.max((before ?? after).w, (before ?? after).h);
    return [name, { reference: before, actual: after, delta }];
  }));
}

async function readImage(blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    const { width, height } = bitmap;
    const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    return { width, height, data: context.getImageData(0, 0, width, height).data };
  } finally {
    bitmap.close();
  }
}

function pixelDiff(a, b) {
  const width = Math.max(a.width, b.width);
  const height = Math.max(a.height, b.height);
  let different = 0;
  let error = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const inA = x < a.width && y < a.height;
    const inB = x < b.width && y < b.height;
    if (!inA || !inB) {
      if (inA || inB) {
        different++;
        error += 3 * 255;
      }
      continue;
    }
    const offsetA = (y * a.width + x) * 4;
    const offsetB = (y * b.width + x) * 4;
    const r = Math.abs(a.data[offsetA] - b.data[offsetB]);
    const g = Math.abs(a.data[offsetA + 1] - b.data[offsetB + 1]);
    const blue = Math.abs(a.data[offsetA + 2] - b.data[offsetB + 2]);
    error += r + g + blue;
    if (Math.max(r, g, blue) > 8) different++;
  }
  const pixels = width * height;
  return { differentPercent: 100 * different / pixels, meanChannelError: error / (pixels * 3) };
}

async function fixture(file) {
  const response = await fetch(`./fixtures/chrome-posts/${file}`);
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
  return response;
}

const linesFor = block => block.lines.map(line => line.text.trimEnd());
const joinBlock = block => linesFor(block).join(' ');

export async function checkPosts() {
  const { cases, skipped, ...provenance } = await (await fixture('manifest.json')).json();
  const rendered = [];
  const fonts = new Map();
  const media = new Map();
  await init();
  for (const { id, url, fixture: inputFile, reference, options, viewport, dom } of cases) {
    const { post, assets: assetFiles } = await (await fixture(inputFile)).json();
    const fontBytes = await Promise.all(fontNamesFor(post).map(name => {
      if (!fonts.has(name)) fonts.set(name, fetch(`/packages/skyshot/fonts/${name}`).then(response => {
        if (!response.ok) throw new Error(`Missing font: ${name}`);
        return response.bytes();
      }));
      return fonts.get(name);
    }));
    const imageBytes = new Map(await Promise.all(Object.entries(assetFiles).map(async ([url, file]) => {
      if (!media.has(file)) media.set(file, fixture(file).then(response => response.bytes()));
      return [url, await media.get(file)];
    })));
    const renderer = new Renderer(fontBytes);
    const input = JSON.stringify(post);
    const config = JSON.stringify(options);
    try {
      const scene = renderer.scene_layout(input, config);
      const result = renderer.render(input, config, imageBytes);
      try {
        const expected = await readImage(await (await fixture(reference)).blob());
        if (expected.width !== dom.frame.w * options.scale || expected.height !== dom.frame.h * options.scale) {
          throw new Error(`${id}: screenshot dimensions differ from the captured frame`);
        }
        const actual = await readImage(new Blob([result.png], { type: 'image/png' }));
        const content = { reference: dom.text, actual: scene.text.map(item => joinBlock(item.block)).join('\n') };
        const lines = { reference: dom.body?.lines ?? [], actual: scene.body ? linesFor(scene.body.block) : [] };
        if (scene.body?.number) {
          const { text, wraps } = scene.body.number;
          if (wraps || !lines.actual.length) lines.actual.push(text);
          else lines.actual[lines.actual.length - 1] += text;
        }
        rendered.push({
          id, url, reference, options, viewport, content, lines,
          contentEdits: edits(graphemes(content.reference), graphemes(content.actual)),
          lineEdits: edits(lines.reference, lines.actual),
          boxes: geometry(dom, scene, options.width),
          pixels: pixelDiff(expected, actual),
          warnings: result.warnings,
        });
      } finally {
        result.free();
      }
    } finally {
      renderer.free();
    }
  }
  return { provenance, cases: rendered, skipped };
}
