// Saving, tried at random. The engine alone, two browsers with two tabs in the first, the import job, and a GitHub in memory, on a clock
// that runs as fast as it can. Connections drop, answers get lost, tabs close at any moment.
//   node tests/random.js [runs=300] [from=1] [steps=60] [story=1]
// A tab only changes what it sees in its newest state (every change leaves a number to tell), so at the end there is exactly one right
// answer. Anything else is a lost change, or an old one that came back.
const fs = require('fs'), vm = require('vm'), crypto = require('crypto'), path = require('path');
const APP = process.env.APP || path.join(__dirname, '..'), ENGINE = fs.readFileSync(APP + '/engine-2.9.js', 'utf8'), PAGE = fs.readFileSync(APP + '/index.html', 'utf8');
const cut = name => { const a = PAGE.indexOf('function ' + name + '('); return PAGE.slice(a, PAGE.indexOf('\n}\n', a) + 3); };
const sha = t => crypto.createHash('sha1').update('blob ' + Buffer.byteLength(t) + '\0').update(t).digest('hex');

function world(seed, A) {
  let r = seed * 7919 + 13; const R = () => (r = (r * 16807) % 2147483647) / 2147483647, pick = l => l[Math.floor(R() * l.length)];
  let now = 1.8e12, q = [], n = 0; const later = (ms, fn, run) => { const t = { at: now + Math.max(0, ms || 0), n: n++, fn, run }; q.push(t); return t; };
  // GitHub
  const H = { files: {}, blobs: {}, commits: [], puts: 0, clashes: 0 };
  H.write = (p, text, message) => { const s = sha(text); H.files[p] = s; H.blobs[s] = text; H.commits.push({ path: p, message: message || '', at: now }); return s; };
  H.read = p => JSON.parse(H.blobs[H.files['data/' + p]]);
  const answer = (status, body) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => JSON.parse(typeof body === 'string' ? body : JSON.stringify(body)), text: async () => typeof body === 'string' ? body : JSON.stringify(body) });
  function serve(url, o) {
    const u = new URL(url), p = u.pathname.replace(/^\/repos\/[^/]+\/moody-data\/?/, ''), m = (o && o.method) || 'GET'; let g;
    if (p === '') return answer(200, { private: true });
    if (p === 'contents/data') return answer(200, Object.keys(H.files).map(f => ({ name: f.slice(5), sha: H.files[f], type: 'file' })));
    if ((g = p.match(/^git\/blobs\/(\w+)$/))) return H.blobs[g[1]] ? answer(200, H.blobs[g[1]]) : answer(404, {});
    if (p === 'commits') { const s = Date.parse(u.searchParams.get('since')) || 0, e = Date.parse(u.searchParams.get('until')) || 9e15; return answer(200, H.commits.filter(c => c.path === u.searchParams.get('path') && c.at >= s && c.at <= e).reverse().slice(0, 100).map(c => ({ commit: { message: c.message } }))); }
    if ((g = p.match(/^contents\/(data\/[\w.]+)$/)) && m === 'PUT') {
      const j = JSON.parse(o.body), have = H.files[g[1]]; if (have && !j.sha) return answer(422, { message: 'sha' }); if (have && have !== j.sha) { H.clashes++; return answer(409, { message: 'does not match' }); }
      H.puts++; return answer(200, { content: { sha: H.write(g[1], Buffer.from(j.content, 'base64').toString('utf8'), j.message) } });
    }
    return answer(404, {});
  }
  // A browser holds what its tabs share. A tab is one run of the engine.
  const browser = name => ({ name, ls: {}, cache: {}, locks: {}, net: 'good', full: false });
  function tab(B, name) {
    const T = { name, B, live: null, toasts: [] };
    T.open = () => {
      const run = { dead: false }, on = {}, D = B; let visible = 'visible'; T.live = run; const listen = (t, f) => { (on[t] = on[t] || []).push(f); }, timer = (fn, ms) => later(ms, () => { if (!run.dead) fn(); }, run);
      const ctx = {
        console: { log() {}, warn() {}, error() {} }, Math: Object.assign(Object.create(Math), { random: R }), URL, URLSearchParams, TextEncoder, TextDecoder, AbortController, setTimeout: timer, clearTimeout: t => { if (t) t.fn = null; }, requestAnimationFrame: f => timer(f, 16),
        Date: class extends Date { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } }, btoa: s => Buffer.from(s, 'latin1').toString('base64'), atob: s => Buffer.from(s, 'base64').toString('latin1'),
        Response: class { constructor(t, o) { this.t = t; this.h = (o && o.headers) || {}; } }, location: { reload() {} }, crypto: {},
        localStorage: { getItem: k => k in D.ls ? D.ls[k] : null, setItem: (k, v) => { if (D.full && /unsaved/.test(k)) throw new Error('full'); D.ls[k] = String(v); }, removeItem: k => { delete D.ls[k]; }, key: i => Object.keys(D.ls)[i], get length() { return Object.keys(D.ls).length; } },
        caches: { open: async () => ({ put: async (k, x) => { if (!run.dead) D.cache[k] = x; }, match: async k => D.cache[k] ? { headers: { get: h => D.cache[k].h[h] }, json: async () => JSON.parse(D.cache[k].t) } : undefined, delete: async () => {} }), delete: async () => {} },
        navigator: { locks: { request: (key, o, cb) => { if (!cb) { cb = o; o = {}; } return new Promise(ok => later(2, () => { if (run.dead) return; if (D.locks[key]) { if (o.ifAvailable) ok(cb(null)); return; } D.locks[key] = run; Promise.resolve(cb({ name: key })).then(v => { if (D.locks[key] === run) delete D.locks[key]; ok(v); }); }, run)); } } },
        fetch: (url, o) => new Promise((ok, no) => {
          const there = 40 + R() * 400, back = 40 + R() * 600, broken = () => { if (!run.dead) no(new TypeError('Load failed')); }, sig = o && o.signal; if (sig) sig.addEventListener('abort', broken);
          if (D.net === 'off') { later(20, broken); return; }
          if (R() < A.lost) { later(there + 200, broken); return; } // never arrives
          if (R() < A.hang) return; // arrives nowhere and nobody says so
          later(there, () => {
            if (R() < A.err) { later(back, () => { if (!run.dead) ok(answer(502, {})); }); return; }
            const a = serve(url, o), gone = o && o.method === 'PUT' && R() < A.gone; later(back, () => { if (run.dead) return; if (gone) broken(); else ok(a); });
          });
        })
      };
      ctx.window = ctx; ctx.addEventListener = listen; ctx.document = { addEventListener: listen, getElementById: () => null }; Object.defineProperty(ctx.document, 'visibilityState', { get: () => visible });
      vm.createContext(ctx); D.ls.lb_gh_token = 'k'; vm.runInContext(ENGINE, ctx);
      vm.runInContext('var archiveOpen = false, WALLS = {}; function renderGrid() {} function listChanged() {} function toast(t) { __toast(t); } function webDone() { return ""; } var _connecting = false, _awake = Promise.resolve(), _saidStore = ""; ' + cut('connect') + cut('listIn'), Object.assign(ctx, { __toast: t => T.toasts.push(t) }));
      vm.runInContext('shareKeyWithWorker = async function() {}; clearFiles = async function() {}; _awake = Promise.race([wakeLists(), lbDelay(3000)]); connect();', ctx);
      run.eval = s => vm.runInContext(s, ctx); run.show = v => { visible = v ? 'visible' : 'hidden'; (on.visibilitychange || []).forEach(f => f()); if (v) (on.focus || []).forEach(f => f()); }; run.online = () => (on.online || []).forEach(f => f());
    };
    T.close = () => { const run = T.live; if (!run) return; run.dead = true; q = q.filter(t => t.run !== run); T.live = null; later(R() * 60, () => { for (const k in B.locks) if (B.locks[k] === run) delete B.locks[k]; }); };
    T.shows = () => T.live && T.live.eval('SEED_POSTS.length > 0 && BOARDS.length > 0');
    T.e = s => T.live.eval(s); T.get = s => JSON.parse(T.live.eval('JSON.stringify(' + s + ')') || 'null');
    return T;
  }
  const flush = () => new Promise(ok => setImmediate(ok));
  async function run(ms) { const end = now + ms; for (;;) { await flush(); await flush(); q.sort((a, b) => a.at - b.at || a.n - b.n); if (!q.length || q[0].at > end) { now = end; return; } const t = q.shift(); now = Math.max(now, t.at); if (t.fn) t.fn(); } }
  return { R, pick, H, browser, tab, run, now: () => now };
}

async function once(seed, A) {
  const W = world(seed, A), { R, pick, H } = W, N = 40, ago = new Date(W.now() - 9e8).toISOString(), story = [], bad = []; let c = 0, day = W.now();
  const posts = Array.from({ length: N }, (_, i) => ({ id: String(2000 + i), visual_tags: ['a'], added_at: ago })), ids = posts.map(p => p.id), edits = ids.slice(0, 30), deletes = ids.slice(30);
  const boards = [1, 2, 3, 4].map(i => ({ id: 'b' + i, name: 'B' + i, postIds: ids.filter((_, k) => k % 4 === i - 1) })), home = {}; boards.forEach(b => b.postIds.forEach(i => { home[i] = b.id; }));
  for (const [f, v] of Object.entries({ posts, boards, trash: [], use: [], vectors: [], links: [] })) H.write('data/' + f + '.json', JSON.stringify(v));
  const one = W.browser('one'), two = W.browser('two'), tabs = [W.tab(one, 'tab 1'), W.tab(one, 'tab 2'), W.tab(two, 'phone')];
  const want = { note: {}, on: {}, names: {}, gone: {}, made: {}, job: [] }, seen = {}, say = s => story.push(((W.now() - day) / 1000).toFixed(1) + 's ' + s);
  boards.forEach(b => { edits.forEach(i => { want.on[b.id + '/' + i] = b.postIds.includes(i); }); want.names[b.id] = b.name; }); edits.forEach(i => { want.note[i] = null; });
  if (A.story) { const w = H.write; H.write = (p, text, m) => { say('          GitHub gets ' + p.slice(5) + ' ' + (m || '') + (process.env.SEE ? ' ' + (text.match(new RegExp(process.env.SEE, 'g')) || []).join(' ') : '')); return w(p, text, m); }; }
  tabs.forEach(t => t.open()); await W.run(4000);
  for (let step = 0; step < A.steps; step++) {
    const t = pick(tabs), x = R();
    if (R() < 0.08) { // the import job files a photo, or writes the tags of one
      const p = H.read('posts.json'), old = want.job.find(j => !j.tag);
      if (old && R() < 0.6) { const y = p.find(y => y.id === old.id); if (y) { y.tag = old.tag = 'coat'; H.write('data/posts.json', JSON.stringify(p), 'Tag'); say('the job tags ' + old.id); } }
      else { const id = String(3000 + want.job.length); p.push({ id, added_at: new Date(W.now()).toISOString() }); want.job.push({ id }); H.write('data/posts.json', JSON.stringify(p), 'Add'); say('the job adds ' + id); }
    }
    if (!t.live) { if (x < 0.6) { t.open(); say(t.name + ' opens'); await W.run(200 + R() * 3000); } else await W.run(R() * 2000); continue; }
    if (!t.shows()) { await W.run(700); continue; }
    if (x < 0.26) { // a note on a photo
      const id = pick(edits), is = t.get(`(SEED_POSTS.find(p => p.id === '${id}') || {}).note || null`);
      if (is === want.note[id]) { const v = 'n' + ++c; t.e(`SEED_POSTS.find(p => p.id === '${id}').note = '${v}'; void syncPostsToGitHub()`); want.note[id] = v; say(`${t.name} writes ${v} on ${id}`); }
    } else if (x < 0.5) { // on or off a board
      const b = pick(boards).id, id = pick(edits), key = b + '/' + id, [is, at] = t.get(`(b => [b.postIds.includes('${id}'), b['at${id}'] || 0])(BOARDS.find(b => b.id === '${b}'))`);
      if (at === (seen[key] || 0)) { t.e(`{ const b = BOARDS.find(b => b.id === '${b}'); b['at${id}'] = ${++c}; ${is ? `b.postIds = b.postIds.filter(i => i !== '${id}')` : `b.postIds.push('${id}'); b.lastAddedAt = Date.now()`}; void saveBoards(getBoards()); }`); seen[key] = c; want.on[key] = !is; say(`${t.name} ${is ? 'takes ' + id + ' off ' : 'puts ' + id + ' on '} ${b}`); }
    } else if (x < 0.55) { const b = pick(boards).id, is = t.get(`BOARDS.find(b => b.id === '${b}').name`); if (is === want.names[b]) { const v = 'B' + ++c; t.e(`BOARDS.find(b => b.id === '${b}').name = '${v}'; void saveBoards(getBoards())`); want.names[b] = v; say(`${t.name} calls ${b} ${v}`); }
    } else if (x < 0.59) { const id = 'new' + ++c, p = pick(edits); t.e(`void saveBoards(getBoards().concat({ id: '${id}', name: 'New', postIds: ['${p}'] }))`); want.made[id] = p; say(`${t.name} makes ${id} with ${p}`);
    } else if (x < 0.69) { // delete, or bring back
      const id = pick(deletes), [here, there, on] = t.get(`[(SEED_POSTS.find(p => p.id === '${id}') || {}).at, (inTrash('${id}') || {}).deletedAt, BOARDS.find(b => b.id === '${home[id]}').postIds.includes('${id}')]`), alive = t.get(`SEED_POSTS.some(p => p.id === '${id}')`);
      if (alive && !there && on && here == seen[id]) { t.e(`void trashPost('${id}')`); seen[id] = t.get(`inTrash('${id}').deletedAt`); want.gone[id] = true; say(`${t.name} deletes ${id}`); }
      else if (!alive && !on && there && there === seen[id]) { t.e(`inTrash('${id}').post.at = ${++c}; void restoreFromTrash('${id}')`); seen[id] = c; want.gone[id] = false; say(`${t.name} brings back ${id}`); }
    } else if (x < 0.77) { t.live.show(false); say(t.name + ' is put away'); await W.run(R() * 800); if (R() < 0.5) { t.close(); say(t.name + ' is closed'); } else { await W.run(R() * 4000); if (t.live) t.live.show(true); say(t.name + ' is back'); }
    } else if (x < 0.82) { t.close(); say(t.name + ' dies'); if (R() < 0.5) { t.open(); say(t.name + ' opens at once'); }
    } else if (x < 0.88) { const B = t.B; B.net = B.net === 'off' ? 'good' : 'off'; say(B.name + ' network ' + B.net); if (B.net === 'good') tabs.forEach(y => { if (y.B === B && y.live) y.live.online(); });
    } else if (x < 0.92) { const on = R() < 0.5; t.e(`savePace(${on ? 10000 : 0})`); say(t.name + (on ? ' in Sort' : ' out of Sort'));
    } else if (x < 0.94 && A.fill) { t.B.full = !t.B.full; say(t.B.name + (t.B.full ? ' has no room' : ' has room')); if (t.B.full) { t.B.full = false; } // room comes and goes, but nothing closes meanwhile
    } else await W.run(R() * 6000);
    await W.run(R() < 0.5 ? R() * 300 : R() * 2500);
  }
  // Everything is opened again with a good connection and looked at until nothing changes.
  const calm = Object.assign({}, A); A.lost = A.err = A.gone = A.hang = 0; say('calm'); one.net = two.net = 'good';
  tabs.forEach(t => { if (t.live) { t.live.show(false); t.close(); } }); await W.run(500); tabs.forEach(t => t.open()); await W.run(100000);
  for (let i = 0; i < 4; i++) { tabs.forEach(t => { t.live.show(false); t.live.show(true); }); await W.run(45000); }
  Object.assign(A, calm);
  const P = H.read('posts.json'), B = H.read('boards.json'), T = H.read('trash.json');
  for (const i in want.note) { const p = P.find(p => p.id === i); if (!p) bad.push('photo ' + i + ' vanished'); else if ((p.note || null) !== want.note[i]) bad.push(`note on ${i} should be ${want.note[i]}, is ${p.note}`); }
  for (const b in want.names) { const x = B.find(x => x.id === b); if (!x) bad.push('board ' + b + ' vanished'); else if (x.name !== want.names[b]) bad.push(`${b} should be called ${want.names[b]}, is ${x.name}`); }
  for (const b in want.made) if (!B.some(x => x.id === b && x.postIds.includes(want.made[b]))) bad.push('board lost: ' + b);
  for (const k in want.on) { const [b, i] = k.split('/'), x = B.find(x => x.id === b); if (x && x.postIds.includes(i) !== want.on[k]) bad.push(want.on[k] ? `${i} should be on ${b}` : `${i} is back on ${b}`); }
  for (const i of deletes) { const a = P.some(p => p.id === i), t = T.some(t => t.post.id === i), on = B.find(b => b.id === home[i]).postIds.includes(i); if (want.gone[i] ? a || !t || on : !a || t || !on) bad.push(`deleted ${!!want.gone[i]}: ${i} in photos ${a}, in trash ${t}, on its board ${on}`); }
  for (const j of want.job) { const p = P.find(p => p.id === j.id); if (!p) bad.push('photo of the job lost: ' + j.id); else if (j.tag && p.tag !== j.tag) bad.push('tags of the job lost: ' + j.id); }
  tabs.forEach(t => { for (const [f, v] of [['posts.json', 'SEED_POSTS'], ['boards.json', 'BOARDS'], ['trash.json', 'TRASH']]) if (t.e('JSON.stringify(' + v + ')') !== H.blobs[H.files['data/' + f]]) bad.push(t.name + ' shows another ' + f + ' than GitHub has'); if (t.e('Object.keys(UNSAVED).filter(f => f !== "use.json").length || LEFT.length')) bad.push(t.name + ' still has something unsaved'); });
  for (const b of [one, two]) for (const k in b.ls) if (/^m2_unsaved_/.test(k)) bad.push('a record is left on ' + b.name + ': ' + b.ls[k].slice(0, 80));
  return { bad, story, puts: H.puts, clashes: H.clashes };
}
module.exports = { once };
if (require.main === module) (async () => {
  const A = Object.assign({ from: 1, runs: 300, steps: 60, lost: 0.04, err: 0.03, gone: 0.08, hang: 0.01, show: 3 }, Object.fromEntries(process.argv.slice(2).map(a => a.split('=')).map(([k, v]) => [k, +v]))), kinds = {}; let failed = 0, shown = 0, puts = 0, clashes = 0;
  for (let s = A.from; s < A.from + A.runs; s++) {
    let r; try { r = await once(s, A); } catch (e) { console.log('seed ' + s + ' stopped: ' + e.stack.split('\n').slice(0, 3).join(' | ')); failed++; continue; }
    puts += r.puts; clashes += r.clashes; if (!r.bad.length) continue; failed++;
    r.bad.forEach(b => { const k = b.replace(/\d+/g, '#').slice(0, 70); kinds[k] = (kinds[k] || 0) + 1; });
    if (shown++ < A.show) { console.log('\nseed ' + s + ': ' + r.bad.slice(0, 5).join(' ; ')); if (A.story) console.log('   ' + r.story.join('\n   ')); }
  }
  console.log('\n' + (A.runs - failed) + ' of ' + A.runs + ' runs right. ' + puts + ' saves, ' + clashes + ' refused because another one came first.' + (failed ? ' ' + JSON.stringify(kinds, null, 1) : '')); process.exit(failed ? 1 : 0);
})();
