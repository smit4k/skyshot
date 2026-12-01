import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function openChrome() {
  const profile = await mkdtemp(join(tmpdir(), 'skyshot-chrome-'));
  const executable = process.env.CHROME ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome');
  const chrome = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-pipe', `--user-data-dir=${profile}`], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  let sequence = 0;
  let buffer = '';
  let stderr = '';
  const pending = new Map();
  const listeners = new Map();
  chrome.stderr.on('data', data => { stderr += data; });
  const rejectPending = error => { for (const { reject } of pending.values()) reject(error); pending.clear(); };
  chrome.on('error', rejectPending);
  chrome.on('exit', code => rejectPending(new Error(`Chrome exited ${code}: ${stderr}`)));
  chrome.stdio[3].on('error', rejectPending);
  chrome.stdio[4].setEncoding('utf8');
  chrome.stdio[4].on('data', data => {
    buffer += data;
    for (let end; (end = buffer.indexOf('\0')) >= 0;) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      listeners.get(message.method)?.(message.params, message.sessionId);
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
        else waiter.resolve(message.result);
      }
    }
  });
  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    });
  }
  const timeout = setTimeout(() => { rejectPending(new Error('Chrome timed out')); chrome.kill(); }, 90_000);
  return {
    send,
    on: (method, listener) => listeners.set(method, listener),
    async close() {
      clearTimeout(timeout);
      chrome.kill();
      await rm(profile, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}
