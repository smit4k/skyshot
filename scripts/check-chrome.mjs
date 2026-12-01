import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openChrome } from './chrome.mjs';
import { posts } from './chrome-post-sources.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const fullPosts = process.argv.includes('--posts');
const mime = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.ttf': 'font/ttf', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.json': 'application/json' };
const server = createServer(async (request, response) => {
  try {
    const path = resolve(root, `.${decodeURIComponent(new URL(request.url, 'http://localhost').pathname)}`);
    if (!path.startsWith(root.endsWith(sep) ? root : root + sep)) throw new Error('Invalid path');
    response.setHeader('content-type', mime[extname(path)] ?? 'application/octet-stream');
    response.end(await readFile(path));
  } catch { response.writeHead(404).end(); }
});
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const chrome = await openChrome();
const { send } = chrome;
try {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  if (fullPosts) {
    await send('Network.enable', {}, sessionId);
    await send('Network.setBlockedURLs', { urls: ['https://*'] }, sessionId);
  }
  const page = fullPosts ? 'chrome-posts.html' : 'chrome.html';
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/tests/${page}` }, sessionId);
  const result = await send('Runtime.evaluate', { expression: '(async () => { while (!globalThis.oracleDone) await new Promise(r => setTimeout(r, 10)); return await globalThis.oracleDone; })()', awaitPromise: true, returnByValue: true }, sessionId);
  assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
  const report = result.result.value;
  await (fullPosts ? checkPostReport(report) : checkLayoutReport(report));
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await chrome.close();
}

async function checkLayoutReport(report) {
  await writeFile(join(root, 'target/chrome-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ chrome: report.userAgent, browserPerformance: report.browserPerformance, layouts: report.layouts, lineBreakMismatches: report.mismatches.length, widthErrorsOver1px: report.widthErrors.length, cards: report.cards, cardMismatches: report.cardMismatches.length, authorHeaders: report.authors.headers, authorMismatches: report.authors.mismatches.length, authorWidthErrorsOver1px: report.authors.widthErrors.length, profileReferences: report.profiles.references, profileIssues: report.profiles.issues.length, report: 'target/chrome-report.json' }, null, 2));
  assert.equal(report.layouts, 2688, 'The complete text corpus must execute');
  assert.equal(report.cards, 192);
  assert.equal(report.authors.headers, 648);
  assert.equal(report.authors.mismatches.length, 0, 'Author-header regressions; inspect target/chrome-report.json');
  assert.equal(report.profiles.references, 6, 'All captured profile references must execute');
  assert.deepEqual(report.profiles.issues, [], 'Profile parity regressions');
  const differences = [...report.mismatches.map(item => ['text', item]), ...report.cardMismatches.map(item => ['card', item])];
  const fingerprints = differences.map(([kind, item]) => `${kind}/${item.key}:${createHash('sha256').update(JSON.stringify(item)).digest('hex')}`);
  const baselinePath = join(root, 'tests/fixtures/chrome-known-differences.json');
  if (process.argv.includes('--update-baseline')) await writeFile(baselinePath, JSON.stringify(fingerprints, null, 2) + '\n');
  const known = new Set(JSON.parse(await readFile(baselinePath, 'utf8')));
  const regressions = fingerprints.filter(key => !known.has(key));
  assert.deepEqual(regressions, [], 'New Chrome differences; inspect target/chrome-report.json');
  if (process.argv.includes('--strict')) assert.equal(differences.length + report.widthErrors.length + report.authors.widthErrors.length, 0, 'Chrome parity still has known differences');
}

async function checkPostReport(report) {
  const reportPath = 'target/chrome-post-report.json';
  await writeFile(join(root, reportPath), JSON.stringify(report, null, 2) + '\n');
  const seen = [...report.cases, ...report.skipped].map(item => item.id).sort();
  assert.deepEqual(seen, posts.map(([id]) => id).sort(), 'Each source must be captured or listed as skipped');
  const scores = Object.fromEntries(report.cases.map(item => [item.id, {
    content: item.contentEdits,
    lines: item.lineEdits,
    geometry: Object.fromEntries(Object.entries(item.boxes).map(([name, box]) => [
      name, box.delta <= 1 && box.reference && box.actual ? 0 : Math.ceil(box.delta * 100) / 100,
    ])),
    pixels: Math.ceil(item.pixels.differentPercent * 100) / 100,
    warnings: item.warnings,
  }]));
  const totals = { content: 0, lines: 0, geometry: 0, pixels: 0, all: 0 };
  for (const score of Object.values(scores)) {
    const stages = {
      content: score.content === 0,
      lines: score.lines === 0,
      geometry: Object.values(score.geometry).every(delta => delta === 0),
      pixels: score.pixels <= 0.5,
    };
    for (const [stage, pass] of Object.entries(stages)) totals[stage] += Number(pass);
    totals.all += Number(Object.values(stages).every(Boolean) && !score.warnings.length);
  }
  console.log(JSON.stringify({
    compared: report.cases.length, passed: totals, skipped: report.skipped, report: reportPath,
  }, null, 2));

  const baselinePath = join(root, 'tests/fixtures/chrome-post-known-differences.json');
  if (process.argv.includes('--update-baseline')) {
    assert.deepEqual(report.skipped, [], 'Review any skipped references before updating the baseline');
    await writeFile(baselinePath, JSON.stringify(scores, null, 2) + '\n');
  }
  const baseline = JSON.parse(await readFile(baselinePath, 'utf8'));
  assert.deepEqual(Object.keys(scores).sort(), Object.keys(baseline).sort(), 'Captured posts changed');
  const regressions = [];
  for (const [id, score] of Object.entries(scores)) {
    const known = baseline[id];
    for (const key of ['content', 'lines', 'pixels']) {
      if (score[key] > known[key]) regressions.push({ id, metric: key, known: known[key], actual: score[key] });
    }
    for (const [name, actual] of Object.entries(score.geometry)) {
      const before = known.geometry[name] ?? 0;
      if (actual > before) regressions.push({ id, metric: name, known: before, actual });
    }
    for (const warning of score.warnings) {
      if (!known.warnings.some(item => item.code === warning.code && item.detail === warning.detail)) {
        regressions.push({ id, warning });
      }
    }
  }
  assert.deepEqual(regressions, [], `New full-post Chrome differences; inspect ${reportPath}`);
  if (process.argv.includes('--strict')) {
    assert.equal(totals.all, posts.length, `Full-post Chrome parity still has differences; inspect ${reportPath}`);
  }
}
