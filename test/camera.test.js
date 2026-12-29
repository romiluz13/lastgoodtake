import { describe, test, before, after } from 'node:test';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findChrome, openCamera } from '../src/camera.js';
import { serve, secure, webpSize } from './fixtures/web.js';

process.env.LASTGOODTAKE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'lastgoodtake-home-'));
const size = { width: 800, height: 600 };
let camera;
before(async () => { camera = await openCamera({ chrome: findChrome() }); });
after(async () => { await camera?.close(); fs.rmSync(process.env.LASTGOODTAKE_HOME, { recursive: true, force: true }); });

async function withSite(routes, run) {
  const site = await serve(routes);
  try { return await run(site); } finally { await site.close(); }
}

test('a page is photographed at the size asked for', async () => {
  await withSite({ '/': '<body style="margin:0;background:#c33">hello</body>' }, async (site) => {
    const shot = await camera.shoot(site.url, size);
    assert.equal(shot.ok, true);
    assert.equal(shot.settled, true);
    assert.equal(shot.finalUrl, site.url);
    assert.deepEqual(webpSize(shot.image), size);
    assert.equal(shot.full, null);
  });
});

const long = (footer) => `<body style="margin:0;background:#fff"><div style="height:3200px;background:#eee">top</div>
<footer style="height:100px;background:${footer}">footer</footer>`;

test('a changed footer on a 3,300 px page is noticed, and the thumbnail stays the top', async () => {
  let footer = '#000';
  await withSite({ '/': (req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(long(footer)); } }, async (site) => {
    const first = await camera.shoot(site.url, size);
    const again = await camera.shoot(site.url, size);
    footer = '#06c';
    const changed = await camera.shoot(site.url, size);
    assert.deepEqual(webpSize(first.image), size);
    assert.deepEqual(webpSize(first.full), { width: 800, height: 3300 });
    assert.ok(first.full.equals(again.full), 'an unchanged page gives the same bytes');
    assert.ok(first.image.equals(changed.image), 'the top of the page did not change');
    assert.ok(!first.full.equals(changed.full), 'the footer change shows in the full picture');
  });
});

test('the full picture stops at 6000 px', async () => {
  await withSite({ '/': '<body style="margin:0"><div style="height:9000px">tall</div>' }, async (site) => {
    const shot = await camera.shoot(site.url, size);
    assert.deepEqual(webpSize(shot.full), { width: 800, height: 6000 });
  });
});

const hero = (height) => `<body style="margin:0"><div style="height:${height};background:#c33"></div><div style="height:2000px;background:#3c3"></div>`;

test('a full-screen hero keeps its on-screen height in the full picture', async () => {
  await withSite({ '/vh': hero('100vh'), '/px': hero('600px') }, async (site) => {
    const vh = await camera.shoot(`${site.url}vh`, size);
    const px = await camera.shoot(`${site.url}px`, size);
    assert.ok(vh.full.equals(px.full));
  });
});

const revealed = (start) => `<body style="margin:0"><div style="height:2000px"></div>
<section style="height:400px;background:#06c;opacity:${start}">later</section>
<script>new IntersectionObserver((seen) => seen.forEach((e) => { if (e.isIntersecting) e.target.style.opacity = 1; }))
.observe(document.querySelector('section'));</script>`;

test('a section that appears on scroll is in the full picture', async () => {
  await withSite({ '/hidden': revealed(0), '/shown': revealed(1) }, async (site) => {
    const hidden = await camera.shoot(`${site.url}hidden`, size);
    const shown = await camera.shoot(`${site.url}shown`, size);
    assert.ok(hidden.full.equals(shown.full));
  });
});

const card = (css) => `<style>@keyframes in { from { opacity: 0 } to { opacity: 1 } } #c { width: 400px; height: 300px; background: #c33; ${css} }</style>
<body style="margin:0"><div id="c"></div>`;

test('an entry animation that starts late still gives a settled picture', async () => {
  await withSite({ '/enter': card('animation: in 600ms 900ms both'), '/done': card('') }, async (site) => {
    const enter = await camera.shoot(`${site.url}enter`, size);
    const done = await camera.shoot(`${site.url}done`, size);
    assert.equal(enter.settled, true);
    assert.ok(enter.image.equals(done.image), 'photographed after the animation ended');
  });
});

test('an endless animation is marked as still moving', async () => {
  const sliding = `<style>@keyframes slide { to { transform: translateX(600px) } }</style>
<div style="width:100px;height:100px;background:#c33;animation:slide 13s linear infinite"></div>`;
  await withSite({ '/': sliding }, async (site) => {
    const started = Date.now();
    const shot = await camera.shoot(site.url, size);
    assert.equal(shot.settled, false);
    assert.equal(shot.ok, true);
    assert.equal(shot.reason, 'The page was still moving.');
    assert.ok(shot.image.length > 0);
    assert.ok(Date.now() - started < 15000);
  });
});

const variants = `<style>#c { height: 300px; background: #c33 } @media (prefers-reduced-motion: reduce) { #c { background: #3c3 } }</style>
<body style="margin:0"><div id="c"></div>`;
const red = '<body style="margin:0"><div style="height:300px;background:#c33"></div>';

test('a page with a calm version is photographed as its author sees it, whatever the machine prefers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lastgoodtake-calm-'));
  const calmMachine = path.join(dir, 'chrome');
  fs.writeFileSync(calmMachine, `#!/bin/sh\nexec "${findChrome()}" --force-prefers-reduced-motion "$@"\n`, { mode: 0o755 });
  const calm = await openCamera({ chrome: calmMachine });
  try {
    await withSite({ '/': variants, '/red': red }, async (site) => {
      const normal = await camera.shoot(`${site.url}red`, size);
      assert.ok((await camera.shoot(site.url, size)).image.equals(normal.image), 'on this machine');
      assert.ok((await calm.shoot(site.url, size)).image.equals(normal.image), 'on a machine that prefers reduced motion');
    });
  } finally {
    await calm.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('content that arrives late from the server is in the picture', async () => {
  const late = `<body style="margin:0"><div id="c" style="height:300px"></div>
<script>fetch('/data').then((r) => r.text()).then((colour) => { document.getElementById('c').style.background = colour; });</script>`;
  const routes = {
    '/late': late,
    '/data': (req, res) => setTimeout(() => { res.end('#3c3'); }, 1500),
    '/green': '<body style="margin:0"><div style="height:300px;background:#3c3"></div>',
  };
  await withSite(routes, async (site) => {
    const shot = await camera.shoot(`${site.url}late`, size);
    const green = await camera.shoot(`${site.url}green`, size);
    assert.equal(shot.settled, true);
    assert.ok(shot.image.equals(green.image));
  });
});

test('a request that never ends does not stop a quiet page from settling', async () => {
  const polling = `<body>hello<script>fetch('/poll'); new EventSource('/events');</script>`;
  await withSite({ '/': polling, '/poll': () => {}, '/events': () => {} }, async (site) => {
    const shot = await camera.shoot(site.url, size);
    assert.equal(shot.settled, true);
    assert.equal(shot.ok, true);
  });
});

test('a blinking text cursor does not count as moving', async () => {
  await withSite({ '/': '<body><input autofocus style="font-size:40px">' }, async (site) => {
    const first = await camera.shoot(site.url, size);
    const second = await camera.shoot(site.url, size);
    assert.equal(first.settled, true);
    assert.ok(first.image.equals(second.image));
  });
});

async function elsewhere(run) {
  const address = Object.values(os.networkInterfaces()).flat().find((one) => one.family === 'IPv4' && !one.internal)?.address;
  if (!address) return false;
  const site = await serve({ '/': '<h1>Outside</h1>' }, address);
  try { await run(site); } finally { await site.close(); }
  return true;
}

test('a redirect to an address that is not this computer is refused before it is loaded', async (t) => {
  const ran = await elsewhere(async (outside) => {
    const routes = {
      '/moved': (req, res) => { res.writeHead(302, { location: outside.url }); res.end(); },
      '/script': `<script>location.href = ${JSON.stringify(outside.url)}</script>`,
    };
    await withSite(routes, async (site) => {
      for (const from of ['moved', 'script']) {
        const shot = await camera.shoot(site.url + from, size);
        assert.equal(shot.ok, false, from);
        assert.equal(shot.image, null, from);
        assert.equal(shot.reason, `The page sent the browser to ${new URL(outside.url).host}, which is not on this computer.`);
      }
      assert.deepEqual(outside.hits, []);
    });
  });
  if (!ran) t.skip('this computer has no network address besides loopback');
});

test('an address that is not this computer is never opened', async () => {
  const shot = await camera.shoot('http://example.invalid/', size);
  assert.equal(shot.ok, false);
  assert.equal(shot.reason, 'Last Good Take only photographs pages on this computer, and example.invalid is not.');
});

test('a frame from another site inside the page is allowed', async (t) => {
  const ran = await elsewhere(async (outside) => {
    await withSite({ '/': `<iframe src="${outside.url}"></iframe>` }, async (site) => {
      const shot = await camera.shoot(site.url, size);
      assert.equal(shot.ok, true);
      assert.ok(outside.hits.length > 0);
    });
  });
  if (!ran) t.skip('this computer has no network address besides loopback');
});

test('a server error is photographed and marked broken', async () => {
  const failing = (req, res) => { res.writeHead(500, { 'content-type': 'text/html' }); res.end('<h1>Boom</h1>'); };
  await withSite({ '/': failing }, async (site) => {
    const shot = await camera.shoot(site.url, size);
    assert.equal(shot.ok, false);
    assert.equal(shot.reason, 'The page answered with error 500.');
    assert.ok(shot.image.length > 0);
  });
});

test('a server that is not running gives no picture and says why', async () => {
  const site = await serve({ '/': 'gone' });
  await site.close();
  const shot = await camera.shoot(site.url, size);
  assert.equal(shot.ok, false);
  assert.equal(shot.image, null);
  assert.match(shot.reason, /^The page did not load/);
});

test('a page that crashed before drawing anything is broken, one with a harmless error is not', async () => {
  const routes = {
    '/crash': '<div id="root"></div><script>throw new Error("boom")</script>',
    '/noisy': '<h1>Works</h1><script>throw new Error("analytics")</script>',
    '/overlay': '<h1>Old content</h1><script>document.body.append(document.createElement("vite-error-overlay"))</script>',
  };
  await withSite(routes, async (site) => {
    const crash = await camera.shoot(`${site.url}crash`, size);
    assert.deepEqual([crash.ok, crash.reason], [false, 'The page crashed with a script error.']);
    assert.equal((await camera.shoot(`${site.url}noisy`, size)).ok, true);
    const overlay = await camera.shoot(`${site.url}overlay`, size);
    assert.deepEqual([overlay.ok, overlay.reason], [false, 'The dev server showed an error on the page.']);
  });
});

test('a page that asks a question is answered and photographed', async () => {
  await withSite({ '/': '<h1>hi</h1><script>alert("stop"); confirm("sure?")</script>' }, async (site) => {
    const shot = await camera.shoot(site.url, size);
    assert.equal(shot.ok, true);
    assert.ok(shot.image.length > 0);
  });
});

test('offline lets the page reach this computer and nothing else', async (t) => {
  const offline = await openCamera({ chrome: findChrome(), offline: true });
  try {
    const ran = await elsewhere(async (outside) => {
      const nearby = await serve({ '/': 'ok' });
      const page = `<img src="${nearby.url}near.png"><img src="${outside.url}far.png">
<script>fetch(${JSON.stringify(`${outside.url}fetch`)}, { mode: 'no-cors' }).catch(() => {}); new WebSocket(${JSON.stringify(outside.url.replace('http', 'ws'))});</script>`;
      try {
        await withSite({ '/': page }, async (site) => {
          await camera.shoot(site.url, size);
          assert.ok(outside.hits.length > 0, 'the page does reach outside without offline');
          outside.hits.length = 0;
          nearby.hits.length = 0;
          const shot = await offline.shoot(site.url, size);
          assert.equal(shot.ok, true);
          assert.deepEqual(outside.hits, []);
          assert.ok(nearby.hits.includes('/near.png'));
          const byName = await offline.shoot(site.url.replace('127.0.0.1', 'localhost'), size);
          assert.equal(byName.ok, true);
        });
      } finally { await nearby.close(); }
    });
    if (!ran) t.skip('this computer has no network address besides loopback');
  } finally { await offline.close(); }
});

test('no extension is loaded', async () => {
  const targets = await camera.page('<p>x</p>', async ({ send }) => (await send('Target.getTargets')).targetInfos);
  assert.ok(targets.length > 0);
  assert.deepEqual(targets.filter((one) => one.url.startsWith('chrome-extension://')), []);
});

test('a page of our own runs in a secure page and its errors come back', async () => {
  const answer = await camera.page('<h1 id="t">hello</h1>', async ({ evaluate }) => {
    await assert.rejects(evaluate('Promise.reject(new Error("no codec"))'), /no codec/);
    return evaluate('[document.getElementById("t").textContent, isSecureContext]');
  });
  assert.deepEqual(answer, ['hello', true]);
});

test('a page that moves itself on this computer is photographed where it ends up', async () => {
  const routes = {
    '/': '<script>setTimeout(() => location.replace("/login"), 200)</script><h1>start</h1>',
    '/login': '<body style="margin:0"><div style="height:300px;background:#3c3"></div>',
  };
  await withSite(routes, async (site) => {
    const moved = await camera.shoot(site.url, size);
    const login = await camera.shoot(`${site.url}login`, size);
    assert.equal(moved.finalUrl, `${site.url}login`);
    assert.ok(moved.image.equals(login.image));
  });
});

test('an error with nothing to show still says which error', async () => {
  await withSite({ '/': (req, res) => { res.writeHead(503); res.end(); } }, async (site) => {
    const shot = await camera.shoot(site.url, size);
    assert.deepEqual([shot.ok, shot.reason], [false, 'The page answered with error 503.']);
  });
});

const portal = (inside) => `<h1>app</h1><script>document.body.appendChild(document.createElement('nextjs-portal'))
.attachShadow({ mode: 'open' }).innerHTML = '${inside}';</script>`;

test('an open Next.js error dialog marks the page broken, its dev indicator does not', async () => {
  await withSite({ '/error': portal('<div data-nextjs-dialog-overlay></div>'), '/fine': portal('<div data-nextjs-toast></div>') }, async (site) => {
    const error = await camera.shoot(`${site.url}error`, size);
    assert.deepEqual([error.ok, error.reason], [false, 'The dev server showed an error on the page.']);
    assert.equal((await camera.shoot(`${site.url}fine`, size)).ok, true);
  });
});

test('offline still reaches every name this computer goes by', async () => {
  const offline = await openCamera({ chrome: findChrome(), offline: true });
  const six = await serve({ '/': 'six' }, '::1');
  const four = await serve({ '/': 'four' });
  try {
    for (const url of [six.url, four.url.replace('127.0.0.1', 'app.localhost'), four.url.replace('127.0.0.1', 'localhost')]) {
      const shot = await offline.shoot(url, size);
      assert.equal(shot.ok, true, `${url}: ${shot.reason}`);
    }
  } finally {
    await offline.close();
    await six.close();
    await four.close();
  }
});

test('a dev server with its own certificate is photographed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lastgoodtake-cert-'));
  const site = await secure(dir);
  try {
    const shot = await camera.shoot(site.url, size);
    assert.equal(shot.ok, true, shot.reason);
  } finally {
    await site.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a page of our own with something that never loads is still handed over', async () => {
  await withSite({ '/never': () => {} }, async (site) => {
    const answer = await camera.page(`<p>x</p><img src="${site.url}never">`, ({ evaluate }) => evaluate('1 + 1'));
    assert.equal(answer, 2);
  });
});

test('a long still page with a gradient gives the same settled picture every time', async () => {
  await withSite({ '/': '<body style="margin:0"><div style="height:3300px;background:linear-gradient(red,blue)">x</div>' }, async (site) => {
    const shots = [];
    for (let i = 0; i < 6; i += 1) {
      const start = Date.now();
      shots.push({ ...(await camera.shoot(site.url, size)), took: Date.now() - start });
    }
    assert.ok(shots.every((shot) => shot.full.equals(shots[0].full)));
    // On a busy computer the time to settle can run out, although nothing on the page moves.
    assert.deepEqual(shots.filter((shot) => shot.took < 5000 && !shot.settled), []);
    assert.ok(shots.some((shot) => shot.settled));
  });
});

// A block that a script slides in over about three seconds, easing out; `hold` stops it half way for that long.
const scripted = (hold) => `<body style="margin:0"><div id="c" style="width:300px;height:300px;background:#06c"></div><script>
const block = document.getElementById('c'), length = 3000, hold = ${hold}, start = performance.now();
const place = (part) => { block.style.transform = 'translateX(' + 400 * part + 'px)'; block.style.opacity = 0.2 + 0.8 * part; };
(function step(now) {
  let t = now - start;
  if (t > length / 2) t = Math.max(length / 2, t - hold);
  const x = Math.min(1, t / length);
  place(x < 0.5 ? x : 1 - (1 - x) * (1 - x) * 2);
  if (x < 1) requestAnimationFrame(step);
})(start);
</script>`;
const arrived = '<body style="margin:0"><div style="width:300px;height:300px;background:#06c;transform:translateX(400px);opacity:1"></div>';

for (const [kind, hold] of [['that runs without a break', 0], ['that pauses half way', 700]]) {
  test(`a script-driven entrance ${kind} is photographed when it has ended`, async () => {
    await withSite({ '/': scripted(hold), '/done': arrived }, async (site) => {
      const done = await camera.shoot(`${site.url}done`, size);
      const shot = await camera.shoot(site.url, size);
      assert.equal(shot.settled, true);
      assert.ok(shot.image.equals(done.image), 'the picture shows the end of the entrance');
    });
  });
}

// A canvas cleared by WebGL; `colour` is a script expression for its red, green and blue at time `now`.
const webgl = (colour) => `<body style="margin:0"><canvas width="400" height="300"></canvas><script>
const gl = document.querySelector('canvas').getContext('webgl'), start = performance.now();
(function draw(now) {
  const t = Math.max(0, now - start);
  gl.clearColor(...(${colour}), 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  requestAnimationFrame(draw);
})(start);
</script>`;

test('a page drawn with WebGL gives a settled picture of what was drawn', async () => {
  await withSite({ '/': webgl('[0.8, 0.2, 0.2]'), '/blank': '<body style="margin:0"><canvas width="400" height="300"></canvas>' }, async (site) => {
    const shot = await camera.shoot(site.url, size);
    const blank = await camera.shoot(`${site.url}blank`, size);
    assert.deepEqual([shot.ok, shot.settled], [true, true], shot.reason);
    assert.ok(!shot.image.equals(blank.image), 'the drawing is in the picture');
  });
});

test('a WebGL scene that never stops is marked moving and keeps its picture', async () => {
  await withSite({ '/': webgl('[(t / 20000) % 1, 0.2, 0.2]') }, async (site) => {
    const shot = await camera.shoot(site.url, size);
    assert.deepEqual([shot.ok, shot.settled, shot.reason], [true, false, 'The page was still moving.']);
    assert.ok(shot.image.length > 0);
  });
});

const leaves = {
  shoot: (url) => `await camera.shoot(${JSON.stringify(url)});`,
  page: () => `await camera.page('<p>x</p>', ({ evaluate }) => evaluate('1'));`,
};
for (const [work, script] of Object.entries(leaves)) {
  test(`the process is free to exit as soon as the camera is closed after ${work}`, async () => {
    await withSite({ '/': '<p>x</p>' }, async (site) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', `
        import { openCamera } from ${JSON.stringify(new URL('../src/camera.js', import.meta.url).href)};
        const camera = await openCamera();
        ${script(site.url)}
        await camera.close();
        console.log('closed');`]);
      let closedAt = null;
      child.stdout.on('data', () => { closedAt = Date.now(); });
      const code = await new Promise((done) => child.once('close', done));
      assert.equal(code, 0);
      assert.ok(Date.now() - closedAt < 1000, `exited ${Date.now() - closedAt} ms after close()`);
    });
  });
}

// Each of these is mostly waiting, so they wait together.
describe('pages that make the camera wait', { concurrency: true }, () => {
  test('a page that hangs gives up with a reason, and the camera still works', async () => {
    await withSite({ '/hang': '<h1>x</h1><script>for (;;) {}</script>', '/fine': '<h1>fine</h1>' }, async (site) => {
      const started = Date.now();
      const shot = await camera.shoot(`${site.url}hang`, size);
      assert.equal(shot.ok, false);
      assert.equal(shot.image, null);
      assert.equal(shot.reason, 'The page did not respond.');
      assert.ok(Date.now() - started < 25000);
      assert.equal((await camera.shoot(`${site.url}fine`, size)).ok, true);
    });
  });

  test('a page that keeps reloading gives an answer and not a failure', async () => {
    await withSite({ '/': '<h1>again</h1><script>setTimeout(() => location.reload(), 30)</script>' }, async (site) => {
      const shot = await camera.shoot(site.url, size);
      assert.equal(typeof shot.ok, 'boolean');
      if (!shot.settled) assert.ok(shot.reason);
    });
  });

  const hung = {
    'an image': '<h1>fine</h1><img src="/never">',
    'a script': '<h1>fine</h1><script async src="/never"></script>',
    'a web font': '<style>@font-face { font-family: f; src: url(/never) } h1 { font-family: f }</style><h1>fine</h1>',
  };
  for (const [kind, page] of Object.entries(hung)) {
    test(`${kind} that never loads does not cost the picture`, async () => {
      await withSite({ '/': page, '/never': () => {} }, async (site) => {
        const shot = await camera.shoot(site.url, size);
        assert.equal(shot.ok, true, shot.reason);
        assert.ok(shot.image.length > 0);
      });
    });
  }
});
