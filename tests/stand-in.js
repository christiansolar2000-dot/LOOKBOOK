// A stand-in for GitHub on this computer, so Moody can be tested without touching the real library.
// It keeps a library in memory, answers like GitHub's API (versions, conflicts, big files) and forgets everything when it stops.
//   node tests/stand-in.js                   a made-up library
//   LIB=/path/to/a/private/copy node tests/stand-in.js     a real one, kept off the public repo
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const APP = process.env.APP || path.join(__dirname, '..'), LIB = process.env.LIB || '', PORT = +(process.env.PORT || 8140), WAIT = +(process.env.WAIT || 60);
const ORIGIN = 'http://localhost:' + PORT, REPO = '/repos/christiansolar2000-dot/moody-data';
const sha = b => crypto.createHash('sha1').update('blob ' + b.length + '\0').update(b).digest('hex');
let files = {}, blobs = {}, trees = {}, log = [], commits = [], fail = 0, lose = 0, deaf = { n: 0, path: '' }, t0 = Date.now(), slow = 0;

function put(p, b) { const s = sha(b); files[p] = s; blobs[s] = b; return s; }
function load() {
  files = {}; blobs = {}; commits = []; fail = lose = slow = 0; deaf = { n: 0, path: '' };
  if (!LIB) { const made = require('./library.js')(ORIGIN + '/raw/christiansolar2000-dot/moody-data/main/'); for (const p in made) put(p, made[p]); return; }
  for (const d of ['data', 'thumbs', 'images', 'originals', 'inbox']) {
    if (!fs.existsSync(path.join(LIB, d))) continue;
    for (const n of fs.readdirSync(path.join(LIB, d))) {
      const f = path.join(LIB, d, n); if (!fs.statSync(f).isFile()) continue;
      if (d === 'data') put(d + '/' + n, Buffer.from(fs.readFileSync(f, 'utf8').split('https://raw.githubusercontent.com').join(ORIGIN + '/raw')));
      else files[d + '/' + n] = 'file:' + f; // read when asked for
    }
  }
}
const bytes = s => s.startsWith('file:') ? fs.readFileSync(s.slice(5)) : blobs[s];
const real = s => s.startsWith('file:') ? sha(bytes(s)) : s;
load();

// The app talks to GitHub by its full address. Here those addresses point at this server instead.
const patch = s => s.split('https://api.github.com').join(ORIGIN + '/gh').split('https://raw.githubusercontent.com').join(ORIGIN + '/raw')
  .split('https:\\/\\/raw\\.githubusercontent\\.com').join('http:\\/\\/localhost:' + PORT + '\\/raw')
  .replace("u.hostname !== 'raw.githubusercontent.com'", "u.pathname.indexOf('/raw/') !== 0").replace('/^\\/christiansolar2000-dot', '/^\\/raw\\/christiansolar2000-dot');
const TYPE = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

http.createServer(async (q, r) => {
  const u = new URL(q.url, ORIGIN), m = q.method, at = Date.now() - t0, parts = []; for await (const d of q) parts.push(d);
  const body = Buffer.concat(parts);
  const send = (code, type, out, wait) => setTimeout(() => { r.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Access-Control-Expose-Headers': '*' }); r.end(out); }, wait === undefined ? WAIT + slow : wait);
  const json = (code, o, wait) => { const s = JSON.stringify(o); note(code, s.length); send(code, 'application/json', s, wait); };
  const note = (code, down) => log.push({ at, m, path: (u.pathname.replace(/^\/gh/, '').replace(REPO, '') || '/').replace(/blobs\/(\w+)$/, (a, x) => 'blobs/' + (Object.keys(files).find(f => files[f] === x) || x)), code, up: body.length, down });
  if (m === 'OPTIONS') return send(204, 'text/plain', '', 0);

  // For the checks: what was asked, what is stored now, a change from another device, a failing save.
  if (u.pathname === '/_log') { const out = JSON.stringify(log); if (u.searchParams.has('reset')) { log = []; t0 = Date.now(); } return send(200, 'application/json', out, 0); }
  if (u.pathname === '/_reset') { load(); log = []; t0 = Date.now(); return send(200, 'text/plain', 'ok', 0); }
  if (u.pathname === '/_file') { const p = u.searchParams.get('path'); if (m === 'PUT') { put(p, body); return send(200, 'text/plain', 'ok', 0); } return files[p] ? send(200, 'application/octet-stream', bytes(files[p]), 0) : send(404, 'text/plain', '', 0); }
  if (u.pathname === '/_commits') return send(200, 'application/json', JSON.stringify(commits), 0);
  if (u.pathname === '/_fail') { fail = +u.searchParams.get('n') || 0; return send(200, 'text/plain', 'ok', 0); }
  if (u.pathname === '/_lose') { lose = +u.searchParams.get('n') || 0; return send(200, 'text/plain', 'ok', 0); } // the save arrives, its answer does not
  if (u.pathname === '/_deaf') { deaf = { n: +u.searchParams.get('n') || 0, path: u.searchParams.get('path') }; return send(200, 'text/plain', 'ok', 0); } // the next times this file is asked for, no answer
  if (u.pathname === '/_slow') { slow = +u.searchParams.get('ms') || 0; return send(200, 'text/plain', 'ok', 0); }

  if (u.pathname.startsWith('/LOOKBOOK/')) {
    const f = path.join(APP, decodeURIComponent(u.pathname.slice(10)) || 'index.html'), x = path.extname(f);
    if (!f.startsWith(APP) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return send(404, 'text/plain', '', 0);
    const b = fs.readFileSync(f); note(200, b.length);
    return send(200, TYPE[x] || 'application/octet-stream', /\.(html|js)$/.test(f) ? patch(b.toString()) : b, WAIT / 2);
  }
  if (u.pathname.startsWith('/raw/')) { note(404, 0); return send(404, 'text/plain', '', 0); } // private: only the image worker, with the key, may fetch photos

  if (u.pathname.startsWith('/gh' + REPO)) {
    const p = decodeURIComponent(u.pathname.slice(('/gh' + REPO).length)).replace(/^\//, '');
    if (!q.headers.authorization) return json(404, { message: 'Not Found' });
    if (/dead/.test(q.headers.authorization)) return json(401, { message: 'Bad credentials' });
    if (!p) return json(200, { private: true, name: 'moody-data' });
    if (deaf.n && m === 'GET' && (p === 'contents/' + deaf.path || p === 'git/blobs/' + files[deaf.path])) { deaf.n--; return json(500, { message: 'Server Error' }); }
    let g = p.match(/^git\/blobs\/(\w+)$/);
    if (g && blobs[g[1]] && /raw/.test(q.headers.accept || '')) { note(200, blobs[g[1]].length); return send(200, 'application/json; charset=utf-8', blobs[g[1]]); }
    if (g) return blobs[g[1]] ? json(200, { sha: g[1], size: blobs[g[1]].length, encoding: 'base64', content: blobs[g[1]].toString('base64').replace(/(.{60})/g, '$1\n') }) : json(404, { message: 'Not Found' });
    if (p === 'commits') return json(200, commits.filter(c => c.path === u.searchParams.get('path')).reverse().map(c => ({ sha: c.sha, commit: { message: c.message } })));
    // Git's own way to change many files in one save: a tree, a commit, then the branch moves.
    const head = 'h' + commits.length; let k;
    if (p === 'git/ref/heads/main') return json(200, { object: { sha: head } });
    if ((k = p.match(/^git\/commits\/(\w+)$/))) return json(200, { sha: k[1], tree: { sha: 'root' + k[1] } });
    if ((k = p.match(/^git\/trees\/root\w+$/))) return json(200, { tree: ['data', 'images', 'originals', 'thumbs'].map(n => ({ path: n, type: 'tree', sha: 'dir' + n })) });
    if ((k = p.match(/^git\/trees\/dir(\w+)$/))) return json(200, { tree: Object.keys(files).filter(f => path.dirname(f) === k[1]).map(f => ({ path: path.basename(f), type: 'blob', sha: 'x' })) });
    if (p === 'git/trees' && m === 'POST') { const j = JSON.parse(body); if (j.tree.some(e => !files[e.path])) return json(422, { message: 'GitRPC::BadObjectState' }); const s = 'made' + commits.length + Date.now(); trees[s] = j.tree; return json(201, { sha: s }); }
    if (p === 'git/commits' && m === 'POST') { const j = JSON.parse(body), s = 'c' + commits.length + Date.now(); trees[s] = { tree: trees[j.tree], parent: j.parents[0], message: j.message }; return json(201, { sha: s }); }
    if (p === 'git/refs/heads/main' && m === 'PATCH') { const c = trees[JSON.parse(body).sha]; if (!c || c.parent !== head) return json(422, { message: 'Update is not a fast forward' }); c.tree.forEach(e => { if (e.sha === null) delete files[e.path]; }); commits.push({ sha: 'c', at: Date.now() - t0, path: c.tree.length + ' files', message: c.message, verb: 'TREE' }); return json(200, {}); }
    if (p === 'dispatches') { note(204, 0); return send(204, 'text/plain', ''); }
    g = p.match(/^contents\/(.+?)\/?$/);
    if (g) {
      const f = g[1], have = files[f];
      if (m === 'GET') {
        if (have) {
          const b = bytes(have);
          if (/raw/.test(q.headers.accept || '')) { note(200, b.length); return send(200, TYPE[path.extname(f)] || 'application/octet-stream', b); }
          return json(200, { type: 'file', name: path.basename(f), path: f, sha: real(have), size: b.length, encoding: b.length > 1e6 ? 'none' : 'base64', content: b.length > 1e6 ? '' : b.toString('base64').replace(/(.{60})/g, '$1\n') });
        }
        const inside = Object.keys(files).filter(k => path.dirname(k) === f);
        return inside.length ? json(200, inside.map(k => ({ type: 'file', name: path.basename(k), path: k, sha: files[k].startsWith('file:') ? 'x' : files[k], size: files[k].startsWith('file:') ? 0 : bytes(files[k]).length }))) : json(404, { message: 'Not Found' });
      }
      if (m === 'PUT' || m === 'DELETE') {
        if (fail > 0) { fail--; return json(500, { message: 'Server Error' }); }
        const j = JSON.parse(body.toString() || '{}');
        if (have && !j.sha) return json(422, { message: 'sha was not supplied' });
        if (have && j.sha !== real(have)) return json(409, { message: f + ' does not match ' + j.sha });
        if (!have && m === 'DELETE') return json(404, { message: 'Not Found' });
        const c = crypto.randomBytes(20).toString('hex'); commits.push({ sha: c, at: Date.now() - t0, path: f, message: j.message, verb: m });
        if (m === 'DELETE') { delete files[f]; return json(200, { commit: { sha: c } }); }
        const s = put(f, Buffer.from(j.content, 'base64'));
        if (lose) { lose--; note(0, 0); return q.socket.destroy(); }
        return json(have ? 200 : 201, { content: { name: path.basename(f), path: f, sha: s }, commit: { sha: c } });
      }
    }
  }
  note(404, 0); send(404, 'text/plain', '', 0);
}).listen(PORT, () => console.log('Moody is at ' + ORIGIN + '/LOOKBOOK/'));
