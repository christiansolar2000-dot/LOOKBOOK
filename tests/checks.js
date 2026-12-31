// Runs the same checks in Chrome and in Safari's engine, on a made-up library.   node tests/checks.js [chrome|safari] [words in the name of a check]
const { spawn } = require('child_process'), path = require('path'), { chrome, safari, wait } = require('./drive.js');
const PORT = process.env.PORT || 8150, O = 'http://localhost:' + PORT, HOME = O + '/LOOKBOOK/', which = process.argv[2] || 'both', only = process.argv.slice(3).join(' ');
const ask = (p, o) => fetch(O + p, o), stored = async n => JSON.parse(await (await ask('/_file?path=data/' + n)).text()), saves = async () => JSON.parse(await (await ask('/_commits')).text()), log = async r => JSON.parse(await (await ask('/_log' + (r ? '?reset' : ''))).text());
const elsewhere = async (n, fn) => { const v = await stored(n); fn(v); await ask('/_file?path=data/' + n, { method: 'PUT', body: JSON.stringify(v) }); }; // a change from another device
const C = []; const check = (name, fn) => C.push([name, fn]);
const is = (ok, why) => { if (!ok) throw new Error(why); };
const until = async (d, fn, a, ms) => { const end = Date.now() + (ms || 12000); let v; while (Date.now() < end) { try { v = await d.run(fn, a); if (v) return v; } catch (e) {} await wait(120); } throw new Error('waited in vain for ' + String(fn).slice(0, 140)); };
const settled = async (d) => { let n = -1; for (let i = 0; i < 40; i++) { const m = (await saves()).length; if (m === n) return; n = m; await wait(900); } }; // no more saves on the way
async function open(d, opt) {
  opt = opt || {};
  if (!opt.keep) { await d.fresh(opt.size); await d.go(HOME + 'icon-180.png'); await d.run(() => { localStorage.setItem('lb_gh_token', 'test-key'); }); }
  await d.go(HOME + (opt.at || '')); await until(d, () => typeof loaded !== 'undefined' && loaded('posts.json') && loaded('boards.json') && loaded('trash.json') && !document.getElementById('opening'), null, 25000); await wait(400);
}
Object.assign(module.exports, { C, check, is, until, open, settled, stored, saves, log, elsewhere, ask, wait, HOME });
require('./list.js');

if (require.main === module) (async () => {
  const server = spawn(process.execPath, [path.join(__dirname, 'stand-in.js')], { env: Object.assign({}, process.env, { PORT }), stdio: 'inherit' }); await wait(900); let bad = 0;
  for (const make of [chrome, safari]) {
    if (which !== 'both' && make.name !== which) continue;
    const d = await make(); console.log('\n' + d.name + (d.version ? ' ' + d.version : '')); let n = 0, all = 0;
    for (const [name, fn] of C) {
      if ((only && !name.includes(only)) || C.findIndex(c => c[0] === name) + 1 < +(process.env.FROM || 0)) continue;
      all++; await ask('/_reset'); d.errors.length = 0;
      try { try { await fn(d); } catch (e) { if (!/aborted due to timeout/.test(e.message)) throw e; console.log('        the test browser stalled, once more: ' + name); await ask('/_reset'); d.errors.length = 0; await fn(d); } if (d.sweep) await d.sweep(); if (d.errors.length) throw new Error('page error: ' + d.errors[0]); n++; console.log('  ok    ' + name); }
      catch (e) { bad++; console.log('  FAIL  ' + name + '\n        ' + e.message.split('\n')[0]); if (process.env.SHOTS) await d.shot(path.join(process.env.SHOTS, make.name + '-' + name.replace(/\W+/g, '-') + '.png')).catch(() => {}); }
    }
    console.log('  ' + n + ' of ' + all + ' passed'); await d.end();
  }
  server.kill(); process.exit(bad ? 1 : 0);
})();
