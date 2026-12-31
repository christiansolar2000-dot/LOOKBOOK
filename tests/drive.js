// Two browsers behind one set of moves, so every check runs the same way in both.
//   chrome: Chrome through Playwright. safari: Safari's engine (WebKitGTK) through WebKitWebDriver on Linux.
const { spawn } = require('child_process'), fs = require('fs');
const wait = ms => new Promise(r => setTimeout(r, ms));
const body = (fn, a) => `return (${fn}).apply(null, ${JSON.stringify(a)})`;

async function chrome() {
  let pw; for (const m of ['playwright', 'playwright-core', '/opt/npm-tools/node_modules/playwright']) try { pw = require(m); break; } catch (e) {}
  const exe = ['/usr/bin/google-chrome', '/usr/bin/chromium'].find(f => fs.existsSync(f));
  const b = await pw.chromium.launch({ executablePath: exe, args: ['--no-sandbox'] }); let c, p, all = []; const d = { name: 'Chrome', errors: [] };
  d.tab = async () => { p = await c.newPage(); all.push(p); p.on('pageerror', e => d.errors.push(String(e))); p.on('dialog', x => x.dismiss()); }; // another tab, and to it
  d.use = async i => { p = all[i]; await p.bringToFront(); }; d.close = async () => { const i = all.indexOf(p); await p.close(); all.splice(i, 1); p = all[all.length - 1]; };
  d.fresh = async (size) => {
    if (c) await c.close();
    c = await b.newContext({ viewport: size || { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: !size, hasTouch: !size }); all = []; await d.tab();
  };
  d.go = u => p.goto(u); d.run = (fn, ...a) => p.evaluate(new Function(body(fn, a))); d.shot = f => p.screenshot({ path: f });
  d.drag = async (a, z, ms) => { // a finger, not a mouse
    const s = await c.newCDPSession(p), n = Math.max(4, Math.round((ms || 160) / 16)), at = i => [{ x: a[0] + (z[0] - a[0]) * i / n, y: a[1] + (z[1] - a[1]) * i / n }];
    await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
    for (let i = 1; i <= n; i++) { await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i) }); await wait(12); }
    await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await s.detach();
  };
  d.mouse = async (a, z) => { await p.mouse.move(a[0], a[1]); await p.mouse.down(); await p.mouse.move(z[0], z[1], { steps: 12 }); await p.mouse.up(); };
  d.tap = async (x, y) => { await p.touchscreen.tap(x, y); };
  d.back = () => p.goBack().catch(() => {}); d.hide = async on => { await p.evaluate(on => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => on ? 'hidden' : 'visible' }); document.dispatchEvent(new Event('visibilitychange')); }, on); };
  d.end = () => b.close(); await d.fresh(); return d;
}

async function safari() {
  const env = Object.assign({}, process.env, { DISPLAY: ':78', WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS: '1', LIBGL_ALWAYS_SOFTWARE: '1' }); ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY'].forEach(k => delete env[k]);
  const bin = require('child_process').execSync('ls /usr/lib/*/webkit2gtk-4.1/MiniBrowser').toString().trim().split('\n')[0], P = 4577, U = `http://127.0.0.1:${P}`;
  const x = spawn('Xvfb', [':78', '-screen', '0', '1300x1100x24'], { stdio: 'ignore' }); await wait(1000);
  const w = spawn('/usr/bin/WebKitWebDriver', ['--port=' + P], { env, stdio: 'ignore' }); await wait(1200);
  let S; const d = { name: 'Safari\u2019s engine', errors: [] };
  const say = async (m, path, o) => { const r = await fetch(U + path, { method: m, headers: { 'Content-Type': 'application/json' }, body: m === 'POST' ? JSON.stringify(o || {}) : undefined, signal: AbortSignal.timeout(90000) }), j = await r.json(); if (j.value && j.value.error) throw new Error(j.value.error + ': ' + String(j.value.message).slice(0, 300)); return j.value; };
  d.fresh = async (size) => {
    if (S) await say('DELETE', '/session/' + S).catch(() => {}); tabs = [];
    const v = await say('POST', '/session', { capabilities: { alwaysMatch: { 'webkitgtk:browserOptions': { binary: bin, args: ['--automation'] } } } }); S = v.sessionId; d.version = v.capabilities.browserVersion;
    await say('POST', `/session/${S}/timeouts`, { script: 60000, pageLoad: 60000 }); await say('POST', `/session/${S}/window/rect`, { width: size ? size.width : 393, height: size ? size.height : 900 });
  };
  let tabs = [], here = 0; const to = async i => { here = i; await say('POST', `/session/${S}/window`, { handle: tabs[i] }); }; // tabs in the order they were opened
  d.tab = async () => { if (!tabs.length) tabs = await say('GET', `/session/${S}/window/handles`); tabs.push((await say('POST', `/session/${S}/window/new`, { type: 'tab' })).handle); await to(tabs.length - 1); }; d.use = i => to(i);
  d.close = async () => { await d.sweep(); await say('DELETE', `/session/${S}/window`); tabs.splice(here, 1); if (tabs.length) await to(tabs.length - 1); };
  d.go = async u => { await d.sweep(); await say('POST', `/session/${S}/url`, { url: u }); await d.run(() => { window.__err = []; window.addEventListener('error', e => { if (e.message) window.__err.push(e.message); }); window.addEventListener('unhandledrejection', e => window.__err.push(String(e.reason))); }); };
  d.sweep = async () => { try { (await d.run(() => window.__err || [])).forEach(e => d.errors.push(e)); } catch (e) {} };
  d.run = async (fn, ...a) => {
    const v = await say('POST', `/session/${S}/execute/async`, { script: `var done = arguments[arguments.length - 1]; Promise.resolve().then(function() { ${body(fn, a)} }).then(function(v) { done({ v: v === undefined ? null : v }); }, function(e) { done({ e: String(e && e.message || e) }); });`, args: [] });
    if (v.e) throw new Error(v.e); return v.v;
  };
  d.shot = async f => fs.writeFileSync(f, Buffer.from(await say('GET', `/session/${S}/screenshot`), 'base64'));
  const act = l => say('POST', `/session/${S}/actions`, { actions: [{ type: 'pointer', id: 'm', parameters: { pointerType: 'mouse' }, actions: l }] });
  d.drag = async (a, z, ms) => { const n = 6, l = [{ type: 'pointerMove', duration: 0, x: Math.round(a[0]), y: Math.round(a[1]) }, { type: 'pointerDown', button: 0 }]; for (let i = 1; i <= n; i++) l.push({ type: 'pointerMove', duration: Math.round((ms || 160) / n), x: Math.round(a[0] + (z[0] - a[0]) * i / n), y: Math.round(a[1] + (z[1] - a[1]) * i / n) }); l.push({ type: 'pointerUp', button: 0 }); await act(l); };
  d.mouse = (a, z) => d.drag(a, z);
  d.tap = (x, y) => act([{ type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y) }, { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 40 }, { type: 'pointerUp', button: 0 }]);
  d.back = () => say('POST', `/session/${S}/back`).catch(() => {});
  d.hide = on => d.run(on => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => on ? 'hidden' : 'visible' }); document.dispatchEvent(new Event('visibilitychange')); }, on);
  d.end = async () => { await d.sweep(); await say('DELETE', '/session/' + S).catch(() => {}); w.kill(); x.kill(); };
  await d.fresh(); return d;
}
module.exports = { chrome, safari, wait };
