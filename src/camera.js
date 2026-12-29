import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const CHROMES = {
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    path.join(os.homedir(), 'Applications/Chromium.app/Contents/MacOS/Chromium'),
  ],
  linux: ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
    .flatMap((name) => ['/usr/bin', '/usr/local/bin', '/snap/bin'].map((dir) => path.join(dir, name))),
};

const MAX_HEIGHT = 6000;
const SETTLE_LIMIT = 6000;
const PAUSE = 250;
// Two equal shots can fall into a pause in an entrance, so the picture has to hold this long.
const HOLD = 1000;
// A request older than this is taken for long polling, which never ends.
const PATIENCE = 3000;
const LOAD_LIMIT = 10000;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
// Unreferenced: a page that loads first must not leave this timer holding the process open.
const loadLimit = () => new Promise((done) => setTimeout(done, LOAD_LIMIT).unref());

// An animation that will end but has not yet, even one still waiting out its delay.
const ENDING_ANIMATION = `document.getAnimations().some((a) => a.playState === 'running'
  && Number.isFinite(a.effect?.getComputedTiming().endTime))`;

export function findChrome() {
  return (CHROMES[process.platform] ?? []).find((file) => fs.existsSync(file)) ?? null;
}

// Lets lazy images and reveal-on-scroll sections appear before the full picture is taken.
const SCROLL_THROUGH = `(async () => {
  const frame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 30)));
  const end = Math.min(document.documentElement.scrollHeight, ${MAX_HEIGHT});
  for (let top = 0; top < end; top += innerHeight) { scrollTo({ top, behavior: 'instant' }); await frame(); }
  scrollTo({ top: 0, behavior: 'instant' });
  await frame();
})()`;

// The page moved or reloaded while we were looking at it.
const MOVED_ON = /navigated|context was destroyed|Cannot find context|Unable to capture screenshot/i;
const READY = `new Promise((done) => {
  if (document.readyState === 'complete') done(true);
  else { addEventListener('load', () => done(true)); setTimeout(done, 4000, true); }
})`;

const LOOKS_LIKE = `({
  // Next.js keeps its portal on every dev page; only an open dialog inside it is an error.
  overlay: !!(document.querySelector('vite-error-overlay')
    || document.querySelector('nextjs-portal')?.shadowRoot?.querySelector('[data-nextjs-dialog-overlay]')),
  blank: !document.body?.innerText.trim() && !document.querySelector('img, svg, canvas, video, iframe'),
})`;

export function isLoopback(address) {
  if (!URL.canParse(address)) return false;
  const { protocol, hostname } = new URL(address);
  return /^https?:$/.test(protocol)
    && (hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(hostname) || /(^|\.)localhost$/.test(hostname));
}

const nothing = (reason, finalUrl) => ({ image: null, full: null, ok: false, reason, settled: false, finalUrl });

const FLAGS = [
  '--headless=new',
  '--remote-debugging-pipe',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-component-extensions-with-background-pages',
  '--disable-sync',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-default-apps',
  '--hide-scrollbars',
  // With the GPU drawing the page, two full-height shots of a still gradient can differ byte for byte.
  '--disable-gpu-rasterization',
  '--mute-audio',
  // Without a login keychain (a temporary HOME, for example) macOS shows a popup for every start.
  '--use-mock-keychain',
  // Only one tab is in front; without these the others slow down and a shot can time out.
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  // A dev server on https usually makes its own certificate.
  '--allow-insecure-localhost',
];

// Everything but this computer goes to a proxy that is not there. Chrome never proxies loopback.
const OFFLINE_FLAGS = [
  '--proxy-server=http://127.0.0.1:1',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE *.localhost, EXCLUDE 127.0.0.1, EXCLUDE ::1',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
];

function connect(chrome, args) {
  const child = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const waiting = new Map();
  const listeners = new Set();
  let nextId = 0;
  let pending = [];
  let gone = false;
  const fail = () => {
    gone = true;
    for (const { reject } of waiting.values()) reject(new Error('Chrome stopped.'));
    waiting.clear();
  };
  const exited = new Promise((done) => child.once('close', done));
  child.once('error', fail);
  exited.then(fail);
  child.stdio[3].on('error', fail);
  child.stdio[4].on('data', (chunk) => {
    let start = 0;
    for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, start)) {
      pending.push(chunk.subarray(start, end));
      const message = JSON.parse(Buffer.concat(pending).toString());
      pending = [];
      start = end + 1;
      if (message.id === undefined) { for (const listener of listeners) listener(message); continue; }
      const call = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) call?.reject(new Error(message.error.message));
      else call?.resolve(message.result);
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  });

  function send(method, params = {}, sessionId, timeout = 15000) {
    if (gone) return Promise.reject(new Error('Chrome stopped.'));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`Chrome did not answer ${method}.`)); }, timeout);
      waiting.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }

  return {
    send,
    on(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    async close() {
      if (!gone) await send('Browser.close', {}, undefined, 3000).catch(() => {});
      const killer = setTimeout(() => child.kill('SIGKILL'), 3000);
      await exited;
      clearTimeout(killer);
    },
  };
}

async function servePage(html) {
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    response.end(html);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
  };
}

export async function openCamera({ chrome = findChrome(), offline = false } = {}) {
  if (!chrome) throw Object.assign(new Error('Google Chrome or Chromium was not found.'), { code: 'NO_CHROME' });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lastgoodtake-chrome-'));
  const removeProfile = () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const browser = connect(chrome, [...FLAGS, ...(offline ? OFFLINE_FLAGS : []), `--user-data-dir=${profile}`, 'about:blank']);
  try {
    await browser.send('Browser.getVersion', {}, undefined, 30000);
  } catch (error) {
    await browser.close();
    removeProfile();
    throw error;
  }

  async function withTab(run) {
    const { browserContextId } = await browser.send('Target.createBrowserContext');
    const unsubscribe = [];
    try {
      const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
      const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
      const send = (method, params, timeout) => browser.send(method, params, sessionId, timeout);
      const on = (listener) => unsubscribe.push(browser.on((message) => { if (message.sessionId === sessionId) listener(message.method, message.params); }));
      return await run({ send, on, targetId });
    } finally {
      for (const off of unsubscribe) off();
      await browser.send('Target.disposeBrowserContext', { browserContextId }).catch(() => {});
    }
  }

  return {
    async shoot(url, { width = 1280, height = 800 } = {}) {
      if (!isLoopback(url)) return nothing(`Last Good Take only photographs pages on this computer, and ${new URL(url).host} is not.`, url);
      return withTab(async ({ send, on, targetId }) => {
        let outside = null;
        let status = 0;
        let threw = false;
        const inFlight = new Map();
        let onLoad;
        const loaded = new Promise((done) => { onLoad = done; });
        on((method, event) => {
          if (method === 'Page.loadEventFired') onLoad();
          else if (method === 'Fetch.requestPaused') {
            const refuse = event.frameId === targetId && !isLoopback(event.request.url);
            if (refuse) outside = new URL(event.request.url).host || event.request.url;
            send(refuse ? 'Fetch.failRequest' : 'Fetch.continueRequest',
              { requestId: event.requestId, ...(refuse && { errorReason: 'BlockedByClient' }) }).catch(() => {});
          } else if (method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
          else if (method === 'Runtime.exceptionThrown') threw = true;
          else if (method === 'Network.responseReceived' && event.type === 'Document' && event.frameId === targetId) status = event.response.status;
          else if (method === 'Network.requestWillBeSent' && !['EventSource', 'WebSocket'].includes(event.type)) inFlight.set(event.requestId, Date.now());
          else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') inFlight.delete(event.requestId);
        });
        const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, 5000)).result.value;
        const refused = () => nothing(`The page sent the browser to ${outside}, which is not on this computer.`, url);
        await send('Page.enable');
        await send('Network.enable');
        await send('Runtime.enable');
        await send('Fetch.enable', { patterns: [{ resourceType: 'Document' }] });
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
        const { errorText } = await send('Page.navigate', { url }, 30000);
        if (outside) return refused();
        if (errorText) return nothing(status >= 400 ? `The page answered with error ${status}.` : `The page did not load (${errorText}).`, url);
        await Promise.race([loaded, loadLimit()]);

        let tall = false;
        const capture = async (clipHeight) => {
          const { data } = await send('Page.captureScreenshot', {
            format: 'webp',
            ...(clipHeight && { clip: { x: 0, y: 0, width, height: clipHeight, scale: 1 }, captureBeyondViewport: true }),
          });
          return Buffer.from(data, 'base64');
        };
        const picture = async () => {
          const { cssContentSize } = await send('Page.getLayoutMetrics');
          const full = Math.min(Math.ceil(cssContentSize.height), MAX_HEIGHT);
          tall = full > height;
          return capture(tall ? full : null);
        };

        const look = async () => {
          // A font that never arrives must not cost the picture.
          await evaluate('Promise.race([document.fonts.ready, new Promise((done) => setTimeout(done, 3000))]).then(() => true)');
          await evaluate(SCROLL_THROUGH);
          // A blinking text cursor would never hold still.
          await evaluate(`document.head.append(Object.assign(document.createElement('style'), { textContent: '* { caret-color: transparent !important }' }))`);

          const deadline = Date.now() + SETTLE_LIMIT;
          let shot = await picture();
          let since = Date.now();
          let same = false;
          while (Date.now() < deadline) {
            await sleep(PAUSE);
            const last = shot;
            shot = await picture();
            same = shot.equals(last);
            if (!same) since = Date.now();
            const loading = [...inFlight.values()].some((since) => Date.now() - since < PATIENCE);
            if (same && Date.now() - since >= HOLD && !loading && !(await evaluate(ENDING_ANIMATION))) break;
          }
          return {
            image: tall ? await capture(height) : shot,
            full: tall ? shot : null,
            seen: await evaluate(LOOKS_LIKE),
            same,
          };
        };

        const giveUp = Date.now() + LOAD_LIMIT;
        let view;
        while (!view) {
          try {
            view = await look();
          } catch (error) {
            if (outside) return refused();
            if (!MOVED_ON.test(error.message)) throw error;
            if (Date.now() > giveUp) return nothing('The page kept reloading.', url);
            await sleep(PAUSE);
            await evaluate(READY).catch(() => {});
          }
        }
        const { image, full, seen, same } = view;
        const { currentIndex, entries } = await send('Page.getNavigationHistory');
        if (outside) return refused();
        let broken = null;
        if (status >= 400) broken = `The page answered with error ${status}.`;
        else if (seen.overlay) broken = 'The dev server showed an error on the page.';
        else if (threw && seen.blank) broken = 'The page crashed with a script error.';
        return {
          image,
          full,
          ok: !broken,
          reason: broken ?? (same ? null : 'The page was still moving.'),
          settled: same,
          finalUrl: entries[currentIndex].url,
        };
      }).catch((error) => {
        if (!error.message.startsWith('Chrome did not answer')) throw error;
        return nothing('The page did not respond.', url);
      });
    },
    // A page of Last Good Take's own, served from this computer, for work that needs a browser.
    async page(html, run) {
      const site = await servePage(html);
      try {
        return await withTab(async ({ send, on }) => {
          await send('Page.enable');
          const loaded = new Promise((done) => on((method) => { if (method === 'Page.loadEventFired') done(); }));
          await send('Page.navigate', { url: site.url });
          await Promise.race([loaded, loadLimit()]);
          const evaluate = async (expression) => {
            // Long enough to record a film.
            const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, 120000);
            if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
            return result.value;
          };
          return run({ evaluate, send });
        });
      } finally {
        await site.close();
      }
    },
    async close() {
      await browser.close();
      removeProfile();
    },
  };
}
