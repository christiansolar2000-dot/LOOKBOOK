// Moody: the engine. It loads, saves, syncs, imports, tags, searches and works out what relates to what.
// It holds no screens. index.html draws those and calls this. It loads first, so nothing here may call a screen while loading.
const GH_USER = 'christiansolar2000-dot';
const GH_REPO = 'moody-data'; // private. The app code stays in the public repo.

// This device may have no room left. What only makes Moody nicer is then skipped.
function keep(k, v) { try { localStorage.setItem(k, v); return true; } catch(e) { console.warn('no room for ' + k); return false; } }
function getGhToken() { return localStorage.getItem('lb_gh_token') || ''; }

// Reliably fetch an image as a data: URL with zero CORS/canvas-taint risk.
// Strategy: if the URL is a GitHub raw URL and we have a token, pull the bytes
// via the GitHub Contents API (returns base64 in JSON — no image request at all,
// so no CORS involved whatsoever). Otherwise fall back to fetch()->blob->dataURL,
// which is also taint-safe since blob/data URLs are always treated as same-origin
// by <canvas>. This replaces the old approach of feeding cross-origin <img> src
// directly into the crop UI, which is what caused the ~40% recrop failure rate.
function fetchImageAsDataUrl(imgUrl) {
  return new Promise(function(resolve, reject) {
    var token = getGhToken();
    var ghMatch = imgUrl && imgUrl.match(/raw\.githubusercontent\.com\/([^\/]+)\/([^\/]+)\/[^\/]+\/(.+)$/);
    function viaFetchBlob() {
      fetch(imgUrl, { cache: 'no-store' }).then(function(r) {
        if (!r.ok) throw new Error('fetch failed: ' + r.status);
        return r.blob();
      }).then(function(blob) {
        var reader = new FileReader();
        reader.onload = function() { resolve(reader.result); };
        reader.onerror = function() { reject(new Error('blob->dataURL failed')); };
        reader.readAsDataURL(blob);
      }).catch(reject);
    }
    if (ghMatch && token) {
      var path = ghMatch[3];
      fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/contents/' + path, {
        headers: { 'Authorization': 'token ' + token, 'Accept': 'application/vnd.github.v3+json' },
        cache: 'no-store'
      }).then(function(r) {
        if (!r.ok) throw new Error('contents api failed: ' + r.status);
        return r.json();
      }).then(function(meta) {
        if (!meta.content) throw new Error('no content in response');
        var mime = /\.png$/i.test(path) ? 'image/png' : 'image/jpeg';
        var b64 = meta.content.replace(/\n/g, '');
        resolve('data:' + mime + ';base64,' + b64);
      }).catch(function() {
        // API path failed (rate limit, bad token, etc) — fall back to direct fetch
        viaFetchBlob();
      });
    } else if (imgUrl && imgUrl.startsWith('data:')) {
      resolve(imgUrl);
    } else {
      viaFetchBlob();
    }
  });
}
function getGeminiKey() { return localStorage.getItem('lb_gemini_key') || ''; }

let SEED_POSTS = [];
var LOCAL_IMG = {}; // id -> object URL for photos added this session, shown until GitHub's CDN has them

// The file's own name when it says something (Dark Lochnagar), or '' (IMG_1234). Same rules as tools/import_inbox.py.
function realName(name) {
  var n = String(name || '').split('/').pop().replace(/\.[a-z0-9]{2,5}$/i, '').split('__').pop().replace(/[_\-+]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (/^(img|dsc|dscn|dscf|pxl|image|photo|picture|pasted|screen ?shot|screen ?recording|shared?|download|untitled|unnamed|file|fullsizerender|received|moody|shot|web|batch|inbox)(?![a-z0-9])/i.test(n)) return '';
  if (/[0-9a-f]{8} ?[0-9a-f]{4}|[0-9a-f]{16}/i.test(n) || (n.match(/\d/g) || []).length > 0.4 * n.replace(/ /g, '').length) return '';
  return /\p{L}{3}/u.test(n) ? n : '';
}
function normTags(tags) {
  var seen = {}, out = [];
  (tags || []).forEach(function(t) {
    t = String(t == null ? '' : t).toLowerCase().replace(/^#/, '').replace(/\s+/g, ' ').trim();
    if (t && !seen[t]) { seen[t] = true; out.push(t); }
  });
  return out;
}
function topTags(n) {
  var c = {};
  SEED_POSTS.forEach(function(p) { (p.visual_tags || []).forEach(function(t) { c[t] = (c[t] || 0) + 1; }); });
  return Object.keys(c).sort(function(a, b) { return c[b] - c[a]; }).slice(0, n);
}

// Reads only the capture date and whether a camera made the file. Location is never read.
function parseExif(buf) {
  var out = { taken_at: '', camera: false };
  try {
    var v = new DataView(buf);
    if (v.getUint16(0) !== 0xFFD8) return out;
    var o = 2;
    while (o + 4 < v.byteLength) {
      var m = v.getUint16(o), len = v.getUint16(o + 2);
      if ((m & 0xFF00) !== 0xFF00 || m === 0xFFDA) break;
      if (m === 0xFFE1 && v.getUint32(o + 4) === 0x45786966) {
        var t = o + 10, le = v.getUint16(t) === 0x4949;
        var dirs = function(off, cb) {
          var n = v.getUint16(off, le);
          for (var i = 0; i < n; i++) { var e = off + 2 + i * 12; cb(v.getUint16(e, le), e); }
        };
        var str = function(e) {
          var n = v.getUint32(e + 4, le), p = n > 4 ? t + v.getUint32(e + 8, le) : e + 8, s = '';
          for (var i = 0; i < n; i++) { var ch = v.getUint8(p + i); if (!ch) break; s += String.fromCharCode(ch); }
          return s.trim();
        };
        var ifd = 0, date = '', orig = '';
        dirs(t + v.getUint32(t + 4, le), function(tag, e) {
          if (tag === 0x010F) out.camera = !!str(e);
          if (tag === 0x0132) date = str(e);
          if (tag === 0x8769) ifd = v.getUint32(e + 8, le);
        });
        if (ifd) dirs(t + ifd, function(tag, e) { if (tag === 0x9003) orig = str(e); });
        var d = (orig || (out.camera ? date : '')).match(/^(\d{4}):(\d\d):(\d\d) (\d\d:\d\d:\d\d)/);
        if (d && d[1] !== '0000') out.taken_at = d[1] + '-' + d[2] + '-' + d[3] + 'T' + d[4];
        return out;
      }
      o += 2 + len;
    }
  } catch(e) { /* malformed metadata: keep whatever was read */ }
  return out;
}
async function readFileMeta(file) {
  var buf = await file.arrayBuffer();
  var h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  var ex = parseExif(buf);
  var shot = !ex.camera && (file.type === 'image/png' || /screen/i.test(file.name || ''));
  return {
    name: realName(file.name),
    hash: Array.from(h).map(function(b) { return b.toString(16).padStart(2, '0'); }).join(''),
    taken_at: ex.taken_at,
    source: ex.camera ? 'camera' : shot ? 'screenshot' : 'file'
  };
}
// Redraws the photo as a plain JPEG, which drops all embedded metadata including GPS.
// Everything that leaves this device (GitHub, Gemini) goes through here.
function cleanImage(file) {
  return new Promise(function(resolve, reject) {
    var url = URL.createObjectURL(file), img = new Image();
    img.onload = function() {
      var s = Math.min(1, 2400 / Math.max(img.naturalWidth, img.naturalHeight));
      var c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * s)); c.height = Math.max(1, Math.round(img.naturalHeight * s));
      var x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      c.toBlob(function(b) {
        if (!b) return reject(new Error('could not process this photo'));
        resolve(new File([b], 'photo.jpg', { type: 'image/jpeg' }));
      }, 'image/jpeg', 0.88);
    };
    img.onerror = function() { URL.revokeObjectURL(url); reject(new Error('could not open this photo')); };
    img.src = url;
  });
}

// ── V2 ADDITIONS (2026-12-16): previews, paste, color, linked words, meaning, Lately ──
function ghUrl(path) { return 'https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/contents/' + path; }
function ghHeaders() { var t = getGhToken(), h = { 'Accept': 'application/vnd.github.v3+json' }; if (t) h['Authorization'] = 'token ' + t; return h; }

// ── PRIVATE STORAGE (2026-12-16) ─────────────────────────────────────────────
// Code is in the public repo; photos and data are in the private repo GH_REPO.
// Nothing loads or saves until this device's key opens it AND GitHub says it is private.
var STORE_OK = false, STORE_MSG = '';
var REPO_API = 'https://api.github.com/repos/' + GH_USER + '/' + GH_REPO;
async function shareKeyWithWorker() {
  var c = await caches.open('moody-key'), t = getGhToken();
  if (t) await c.put('key', new Response(t)); else await c.delete('key');
  if (!('serviceWorker' in navigator)) throw new Error('This browser cannot show private photos. Use a normal (not private) tab.');
  await navigator.serviceWorker.register('sw.js');
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) await Promise.race([
    new Promise(function(r) { navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }); }),
    new Promise(function(r) { setTimeout(r, 3000); })
  ]);
}

// Without a working image worker, private photos fail to load on their own. Fetch them here instead.
var _direct = {};
function directPhoto(src, path) {
  if (!_direct[src]) _direct[src] = fetch(ghUrl(path), { headers: Object.assign(ghHeaders(), { 'Accept': 'application/vnd.github.raw+json' }), cache: 'no-store' }).then(function(r) {
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.blob();
  }).then(function(b) { return URL.createObjectURL(new Blob([b], { type: 'image/jpeg' })); });
  return _direct[src];
}
// Loads a photo off screen and answers with an address that shows at once. Images that are not on
// the page never reach the error listener below, so the direct route is taken here as well.
function warmPhoto(src) {
  function shown(u) {
    return new Promise(function(ok, no) { var im = new Image(); im.onload = function() { ok(u); }; im.onerror = function() { no(new Error('not loaded')); }; im.src = u; });
  }
  return shown(src).catch(function(e) {
    var m = src.match(/^https:\/\/raw\.githubusercontent\.com\/[^\/]+\/moody-data\/main\/((?:images|thumbs|originals)\/[^?#]+)/);
    if (!m || !getGhToken()) throw e;
    return directPhoto(src, m[1]).then(shown, function(err) { delete _direct[src]; throw err; });
  });
}
document.addEventListener('error', function(e) {
  var img = e.target;
  if (!img || img.tagName !== 'IMG' || !getGhToken()) return;
  var m = img.src.match(/^https:\/\/raw\.githubusercontent\.com\/[^\/]+\/moody-data\/main\/((?:images|thumbs|originals)\/[^?#]+)/);
  if (!m) return;
  e.stopImmediatePropagation();
  var src = img.src;
  directPhoto(src, m[1]).then(function(u) { if (img.src === src) img.src = u; }, function(err) {
    delete _direct[src]; console.warn('photo not loaded', m[1], err);
    // A missing preview falls back to the full photo.
    if (m[1].indexOf('thumbs/') === 0 && img.src === src) img.src = src.replace('/thumbs/', '/images/');
  });
}, true);

async function forgetDevice() {
  keepRecord = function() {}; // leaving the page would write it again
  await Promise.race([Promise.all(['moody-key', 'moody-img', KEPT].map(function(n) { return caches.delete(n); })).catch(function() {}), lbDelay(3000)]);
  Object.keys(localStorage).forEach(function(k) { if (k.indexOf(RECORD) === 0 || k === 'm2_gone' || /^m2_\w+_cache$/.test(k)) localStorage.removeItem(k); });
  location.reload();
}
// Nothing loads or saves until this device's key opens the storage AND GitHub says it is private.
async function prepareStore() {
  if (!getGhToken()) { STORE_MSG = 'Add your storage key in Settings to open your photos.'; return false; }
  // The image worker is a speed-up, never a gate: some iPhone browsers leave it waiting forever.
  await Promise.race([shareKeyWithWorker().catch(function(e) { console.warn('image worker', e); }), lbDelay(4000)]);
  try {
    var l = versions().catch(function(e) { return e; }), r = await timed(15000, function(signal) { return fetch(REPO_API, { headers: ghHeaders(), cache: 'no-store', signal: signal }); }); l = await l;
    if (r.status === 401) { STORE_MSG = 'GitHub no longer accepts this key. Add a new one in Settings.'; return false; }
    if (r.status === 404 || (r.status === 403 && !refused(r).rest)) { STORE_MSG = 'This key cannot open ' + GH_REPO + '. Give it access on GitHub, or add a new key in Settings.'; return false; }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    if ((await r.json()).private !== true) { STORE_MSG = GH_REPO + ' is public, so saving is off. Make it private on GitHub, then reload.'; return false; }
    if (l) throw l;
    // First run: create the empty lists. Existing files are never touched.
    for (var name of ['posts.json', 'boards.json', 'trash.json', 'use.json', 'vectors.json']) {
      if (SHAS[name]) continue;
      var p = await fetch(ghUrl('data/' + name), { method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()), body: JSON.stringify({ message: 'Create ' + name, content: btoa('[]') }) });
      if (p.status === 403 || p.status === 404) { STORE_MSG = 'This key can read ' + GH_REPO + ' but not save to it. Its Contents permission must be Read and write.'; return false; }
      if (p.ok) SHAS[name] = (await p.json()).content.sha; else if (p.status !== 409 && p.status !== 422) throw new Error('HTTP ' + p.status);
    }
    STORE_OK = true; STORE_MSG = '';
    return true;
  } catch(e) {
    STORE_MSG = 'Could not reach GitHub. Showing what is saved on this device.';
    console.warn('store check failed', e);
    return null; // worth another try
  }
}
function lbDelay(ms) { return new Promise(function(res) { setTimeout(res, ms); }); }
function ghBackoff(attempt) { return 400 * (attempt + 1) + Math.random() * 400; }

// ── THE LISTS ────────────────────────────────────────────────────────────────
// Photos, boards, the trash, ties, use and meaning are lists in data/ of the private repo. For each one this device keeps
//   GH_BASE   the version that changes are measured against, item by item. It is sure once GitHub has answered. Until then he
//             looks at the copy, and what he changes waits
//   a copy    of the last version from GitHub, so a list is only downloaded again after it changed
//   a record  of what was changed here and is not on GitHub yet, so closing Moody does not lose it. Every open tab has its own
// A save names the version it is based on. If another device saved in between, GitHub refuses it, and the two are merged
// item by item: changes and deletes made here win, what the other device added or changed stays.
var LISTS = {
  'posts.json': { get: function() { return SEED_POSTS; }, set: function(v) { SEED_POSTS = v; }, key: _postKey, both: mergePost },
  'boards.json': { get: function() { return BOARDS; }, set: function(v) { BOARDS = v; }, key: _boardKey, both: mergeBoard },
  'trash.json': { get: function() { return TRASH; }, set: function(v) { TRASH = v; }, key: _trashKey },
  'links.json': { get: function() { return LINKS; }, set: function(v) { LINKS = v; _linkMap = null; }, key: _postKey },
  'use.json': { get: function() { return USE; }, set: function(v) { USE = v; }, key: _postKey },
  'vectors.json': { get: function() { return VECS; }, set: function(v) { VECS = v; indexVecs(); }, key: _postKey }
};
var KEPT = 'moody-lists', GH_BASE = {}, SHAS = {}, _past = {}, _lookedAt = 0;
Object.keys(LISTS).forEach(function(f) { GH_BASE[f] = { sha: null, map: {}, sure: false }; });
function loaded(file) { return GH_BASE[file].sure; }

// UNSAVED is what this tab has that GitHub does not: item -> [as it was, as it is now]. null means not there.
var RECORD = 'm2_unsaved_', MINE = RECORD + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), UNSAVED = {}, SENT = {}, LEFT = [], _noRoom = false, _sends = 0;
if (navigator.locks) navigator.locks.request(MINE, function() { return new Promise(function() {}); }).catch(function() {}); // held for as long as this tab is open
function changesIn(file) {
  var was = GH_BASE[file].map, now = ghMapOf(LISTS[file].get(), LISTS[file].key), d = {}, k;
  for (k in now) if (now[k] !== was[k]) d[k] = [k in was ? was[k] : null, now[k]];
  for (k in was) if (!(k in now)) d[k] = [was[k], null];
  return d;
}
function remember(file) {
  var d = changesIn(file);
  if (Object.keys(d).length) UNSAVED[file] = d; else if (UNSAVED[file]) delete UNSAVED[file]; else return;
  keepRecord();
}
function keepRecord() {
  if (!LEFT.length && !Object.keys(UNSAVED).length && !Object.keys(SENT).length) { localStorage.removeItem(MINE); _noRoom = false; return; }
  var text = JSON.stringify({ left: LEFT, d: UNSAVED, sent: SENT });
  if (!(_noRoom = !keep(MINE, text))) return;
  localStorage.removeItem('m2_img_hashes'); localStorage.removeItem('m2_ratio'); // these can be worked out again
  _noRoom = !keep(MINE, text);
}
// What a closed tab could not save goes into the record of the first tab that looks, oldest first. The lock tells whether its tab
// is still open. Answers whether some belong to a tab that is.
async function takeOver() {
  var keys = [], open = false;
  function read(k, lock) {
    var r = null;
    if (!lock) { open = true; return; }
    try { r = JSON.parse(localStorage.getItem(k)); } catch(e) {}
    localStorage.removeItem(k);
    if (r && r.d) { LEFT = LEFT.concat(r.left || [], { d: r.d, sent: r.sent || {} }); keepRecord(); }
  }
  for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k.indexOf(RECORD) === 0 && k !== MINE) keys.push(k); }
  for (var key of keys.sort()) if (navigator.locks) await navigator.locks.request(key, { ifAvailable: true }, read.bind(null, key)); else read(key, true);
  return open;
}
function leftOn(file) { return LEFT.filter(function(r) { return r.d[file] || r.sent[file]; }); }
function settle(file) { // what closed tabs left for this list is dealt with
  LEFT.forEach(function(r) { delete r.d[file]; delete r.sent[file]; });
  LEFT = LEFT.filter(function(r) { return Object.keys(r.d).length || Object.keys(r.sent).length; }); keepRecord();
}
// Changes go on top of a list, item by item.
function replay(file, list, d, old) {
  var L = LISTS[file], was = {}, mine = [], n = 0;
  for (var k in d) { n++; if (d[k][0] !== null) was[k] = d[k][0]; if (d[k][1] !== null) mine.push(JSON.parse(d[k][1])); }
  return n ? ghMerge3(was, mine, list, L.key, L.both, old) : list;
}
// A photo or board stays the same object when a new version of it comes in, so a screen that holds one never edits a lost copy.
function sameObjects(file, list) {
  var L = LISTS[file], old = {};
  L.get().forEach(function(o) { old[L.key(o)] = o; });
  return list.map(function(n) {
    var id = L.key(n), o = old[id];
    if (!o || o === n) return n;
    delete old[id]; Object.keys(o).forEach(function(k) { delete o[k]; });
    return Object.assign(o, n);
  });
}
function setBase(file, sha, list, sure) {
  var was = GH_BASE[file].sha;
  if (was && was !== sha) _past[was] = Date.now(); // an answer that comes in late is not news
  delete _past[sha]; if (sure && sha) SHAS[file] = sha;
  GH_BASE[file] = { sha: sha, map: ghMapOf(list, LISTS[file].key), sure: sure };
}
// A version comes in, and what is not on GitHub yet goes back on top of it: first what closed tabs left, then what changed here.
// With the copy that is only to look at. What closed tabs left is dealt with once it went on top of the version GitHub has now.
function take(file, sha, list, sure) {
  var mine = changesIn(file), left = leftOn(file), full = left.reduce(function(l, r) { return replay(file, l, r.d[file], true); }, list);
  setBase(file, sha, sure ? list : full, sure);
  LISTS[file].set(sameObjects(file, replay(file, full, mine)));
  dropMarks(file, sha); remember(file);
  if (sure && left.length) settle(file);
}
async function keepCopy(file, sha, text) {
  try { await (await caches.open(KEPT)).put('/' + file, new Response(text, { headers: { 'X-Version': sha } })); } catch(e) { console.warn('copy not kept', file, e); }
}
function keptCopy(file) { // some phones leave this waiting forever
  async function open() { var r = await (await caches.open(KEPT)).match('/' + file), l = r && await r.json(); return Array.isArray(l) ? { sha: r.headers.get('X-Version'), list: l } : null; }
  return Promise.race([open().catch(function() { return null; }), lbDelay(3000)]).then(function(c) { return c || null; });
}
// A request that never gets an answer would hold up every save after it.
function timed(ms, run) {
  var c = new AbortController(), t = setTimeout(function() { c.abort(); }, ms);
  return run(c.signal).finally(function() { clearTimeout(t); });
}
function refused(r) { var e = new Error('HTTP ' + r.status); e.status = r.status; e.rest = !!r.headers.get('retry-after') || r.headers.get('x-ratelimit-remaining') === '0'; return e; }
// One look at the folder tells which lists changed.
function versions() {
  return timed(15000, async function(signal) {
    var r = await fetch(ghUrl('data'), { headers: ghHeaders(), cache: 'no-store', signal: signal }), s = {};
    if (r.status !== 404) { if (!r.ok) throw refused(r); (await r.json()).forEach(function(f) { s[f.name] = f.sha; }); }
    SHAS = s; _lookedAt = Date.now();
  });
}
function download(file, sha) {
  return timed(60000, async function(signal) {
    var r = await fetch(REPO_API + '/git/blobs/' + sha, { headers: Object.assign(ghHeaders(), { 'Accept': 'application/vnd.github.raw+json' }), cache: 'no-store', signal: signal });
    if (!r.ok) throw refused(r);
    var text = await r.text(), list = JSON.parse(text);
    if (!Array.isArray(list)) throw new Error(file + ' on GitHub is not a list');
    keepCopy(file, sha, text);
    return list;
  });
}
// A save can arrive while its answer gets lost. Every save has a mark in its message, so a later look can tell that it did arrive,
// and what others changed after it is not undone.
async function checkSent(file) {
  for (var r of leftOn(file).concat({ sent: SENT })) {
    var yes = [];
    for (var s of r.sent[file] || []) if (await arrived(file, s)) yes.push(s);
    yes.forEach(function(s) {
      for (var k in s.d) {
        var was = s.d[k][0], is = s.d[k][1], map = GH_BASE[file].map, d = r.d && (r.d[file] = r.d[file] || {});
        if (d) { d[k] = [is, d[k] ? d[k][1] : was]; if (d[k][0] === d[k][1]) delete d[k]; } else if (is === null) delete map[k]; else map[k] = is;
      }
    });
    if (r.d) { r.d[file] = r.d[file] || {}; delete r.sent[file]; } else if (yes.length) dropMarks(file);
  }
}
function dropMarks(file, sha) { // of the saves without an answer, only one based on the version GitHub has now can still arrive
  if (!SENT[file]) return;
  SENT[file] = SENT[file].filter(function(s) { return sha && s.base === sha; }); if (!SENT[file].length) delete SENT[file];
  remember(file); keepRecord();
}
function arrived(file, s) {
  return timed(15000, async function(signal) {
    for (var when of ['&since=' + new Date(s.at - 6e5).toISOString() + '&until=' + new Date(s.at + 6e5).toISOString(), '']) { // the second look is for a clock that is wrong
      var r = await fetch(REPO_API + '/commits?path=data/' + file + when + '&per_page=100', { headers: ghHeaders(), cache: 'no-store', signal: signal });
      if (!r.ok) throw refused(r);
      if ((await r.json()).some(function(c) { return c.commit.message.indexOf('(' + s.id + ')') >= 0; })) return true;
    }
    return false;
  });
}
// Brings in a list if GitHub has a version this device has not seen yet. Answers with what is new in it, or null when nothing changed.
async function pull(file, again) {
  var L = LISTS[file], sha = SHAS[file] || null, b = GH_BASE[file], open = SENT[file] || leftOn(file).length, had = {}, c;
  if (!sha && b.sha) return null; // a list never just disappears
  if (!open && b.sha === sha && (sha || b.sure)) { b.sure = true; return null; }
  if (!open && b.sure && !again && Date.now() - (_past[sha] || 0) < 20000) return null;
  if (open) await checkSent(file);
  if (sha) { c = await keptCopy(file); c = c && c.sha === sha ? c.list : await download(file, sha); }
  L.get().forEach(function(x) { had[L.key(x)] = true; });
  take(file, sha, c || [], true);
  return b.sha ? L.get().filter(function(x) { return !had[L.key(x)]; }) : [];
}
// First what this device kept, before anything is asked of GitHub.
function wakeLists() {
  return Promise.race([takeOver(), lbDelay(1000)]).then(function(open) { if (open) return Promise.race([lbDelay(250).then(takeOver), lbDelay(1000)]); }).catch(function(e) { console.warn('unsaved changes not read', e); }).then(function() {
    return Promise.all(Object.keys(LISTS).map(async function(f) { var c = await keptCopy(f) || oldCopy(f); if (c && !loaded(f)) take(f, c.sha, c.list, false); }));
  });
}
async function pullAll() {
  var fresh = 0;
  await Promise.all(Object.keys(LISTS).map(async function(f) {
    var first = !loaded(f), came;
    try { came = await pull(f); } catch(e) { console.warn(f + ' not loaded', e); return; }
    if (came && f === 'posts.json') fresh = came.length;
    if (first || came) listIn(f, first, came);
  }));
  return fresh;
}
function openLists() { return ghSerialize(pullAll).then(catchUp); }
// Changes from another tab or device show up when he comes back to this one. Answers how many photos are new.
var _refresh = null;
function refreshLists() {
  if (!STORE_OK) return Promise.resolve(0);
  if (!_refresh) _refresh = ghSerialize(async function() { await Promise.race([takeOver(), lbDelay(3000)]); await versions(); return pullAll(); }).finally(function() { _refresh = null; });
  return _refresh;
}
// The first start after 2.8 shows the copies 2.8 kept. What it could not send goes out now, then they make room.
function oldList(n) { try { var l = JSON.parse(localStorage.getItem('m2_' + n + '_cache')); return Array.isArray(l) ? l : []; } catch(e) { return []; } }
function oldCopy(file) { var n = file.replace('.json', ''), l = /^(posts|boards|trash)$/.test(n) ? oldList(n) : []; return l.length ? { sha: null, list: l } : null; }
async function leaveOld() {
  if (waitsLeft()) return; // next time
  var ties = oldList('links').filter(function(l) { return l.pending && !LINKS.some(function(x) { return x.id === l.id; }); });
  ties.forEach(function(l) { delete l.pending; LINKS.push(l); });
  if (ties.length) { _linkMap = null; save('links.json'); }
  for (var n of ['notes', 'pairs']) {
    var mine = oldList(n).filter(function(x) { return x.pending; }), path = 'data/' + n + '.json', there = [];
    if (!mine.length) continue;
    if (SHAS[n + '.json']) there = JSON.parse(decodeURIComponent(escape(atob(await readRepoFile(path)))));
    mine = mine.filter(function(x) { delete x.pending; return !there.some(function(y) { return y.id === x.id; }); });
    if (mine.length) await putRepoFile(path, textB64(JSON.stringify(there.concat(mine))), 'Update ' + n + '.json');
  }
  ['posts', 'boards', 'trash', 'canvas', 'notes', 'pairs', 'use', 'links', 'old_review'].forEach(function(k) { localStorage.removeItem('m2_' + k + '_cache'); });
}

// ── SAVING ───────────────────────────────────────────────────────────────────
// Every write goes through one line, so no two ever race each other to the storage.
// A change is remembered on this device at once and sent right away. While he sorts, changes wait for each other and go
// together, at most once every PACE milliseconds. Photos go first, then boards, then the trash. Whatever still waits goes along.
var _ghWriteChain = Promise.resolve(), PACE = 0, _due = {}, _waiting = [], _dueTimer = null, _sentAt = 0, _again = 0, _againTimer = null, _told = false;
function ghSerialize(fn) {
  var run = _ghWriteChain.then(function() { return fn(); });
  _ghWriteChain = run.then(function(){}, function(){}); // never let the chain break
  return run;
}
function textB64(t) { return btoa(unescape(encodeURIComponent(t))); }
function save() {
  var files = Array.from(arguments), p;
  files.forEach(function(f) { remember(f); _due[f] = true; });
  p = new Promise(function(done) { _waiting.push({ files: files, done: done }); });
  if (!PACE || document.visibilityState === 'hidden') send(); else if (!_dueTimer) _dueTimer = setTimeout(send, Math.max(1000, _sentAt + PACE - Date.now()));
  return p;
}
function savePace(ms) { PACE = ms; if (!ms) send(); }
function send() {
  var files = Object.keys(LISTS).filter(function(f) { return _due[f] || UNSAVED[f]; }), who = _waiting;
  clearTimeout(_dueTimer); _dueTimer = null; _due = {}; _waiting = [];
  if (!files.length) return Promise.resolve();
  return ghSerialize(async function() {
    var out = {}, stop = null, no;
    _sentAt = Date.now();
    for (var f of files) { var linked = /^(posts|boards|trash)/.test(f); out[f] = linked && stop ? stop : await write(f); if (linked && !out[f].ok) stop = out[f]; }
    who.forEach(function(w) { var bad = w.files.find(function(f) { return !out[f].ok; }); w.done(bad ? { ok: false, reason: out[bad].reason } : { ok: true }); });
    no = files.filter(function(f) { return !out[f].ok; });
    if (!no.length) _again = 0;
    if (unfinished()) tryLater(no.length && no.every(function(f) { return out[f].stop; }));
    else { clearTimeout(_againTimer); if (_told) { _told = false; toast('Your last changes are saved now.', 4000, 'ok'); } }
    if (GONE.length && out['trash.json'] && out['trash.json'].ok) clearFiles();
  });
}
async function write(file) {
  var d, text, mark, r, sha;
  if (!getGhToken()) return { ok: false, stop: true, reason: 'Connect Moody in Settings, then try again.' };
  if (!STORE_OK) return { ok: false, reason: STORE_MSG || 'Still connecting to GitHub.' };
  try {
    if (!loaded(file) || SENT[file]) await askFor([file]); // first what GitHub has, and whether the last save did arrive
    for (var tries = 0; ; tries++) {
      d = changesIn(file);
      if (!Object.keys(d).length) { remember(file); return { ok: true }; } // GitHub has it all
      if ((text = shrunk(file))) return { ok: false, reason: text };
      text = JSON.stringify(LISTS[file].get());
      mark = { id: MINE.slice(RECORD.length) + '.' + (++_sends), at: Date.now(), base: GH_BASE[file].sha, d: d };
      SENT[file] = (SENT[file] || []).slice(-7).concat(mark); UNSAVED[file] = d; keepRecord();
      r = await timed(90000, async function(signal) {
        var body = { message: 'Update ' + file + ' (' + mark.id + ')', content: textB64(text) }; if (mark.base) body.sha = mark.base;
        var a = await fetch(ghUrl('data/' + file), { method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()), body: JSON.stringify(body), signal: signal });
        if (a.status >= 500) throw refused(a); // it may have arrived all the same
        return a.ok ? (await a.json()).content.sha : refused(a);
      });
      if (typeof r === 'string') {
        setBase(file, r, JSON.parse(text), true); delete SENT[file]; keepCopy(file, r, text); remember(file); // edits made while this was on its way still count as unsaved
        return { ok: true };
      }
      SENT[file].pop(); if (!SENT[file].length) delete SENT[file]; keepRecord();
      if ((r.status !== 409 && r.status !== 422) || tries > 3) throw r;
      if (tries) await lbDelay(ghBackoff(tries));
      await askFor([file], true); // another device saved first
    }
  } catch(e) {
    console.error(file + ' not saved', e);
    return { ok: false, stop: e.status === 401 || ((e.status === 403 || e.status === 404) && !e.rest), reason: _noRoom ? 'Not saved yet, and this device has no room left to remember it. Keep Moody open until it is.' : whyNot(e) };
  }
}
async function askFor(files, again) {
  await versions();
  for (var f of files) { var first = !loaded(f), came = await pull(f, again); if (first || came) listIn(f, first, came); }
}
// More than half of a list gone at once is a mistake of Moody's, never something he did. Back to what GitHub has.
function shrunk(file) {
  var map = GH_BASE[file].map, had = Object.keys(map), has = LISTS[file].get().length, what = { 'posts.json': ' photos', 'boards.json': ' boards' }[file] || ' lines';
  if (file === 'trash.json' || had.length < 10 || has >= had.length * 0.5) return '';
  LISTS[file].set(sameObjects(file, had.map(function(k) { return JSON.parse(map[k]); }))); remember(file); listIn(file, false, []);
  return 'Not saved. This would have taken away ' + (had.length - has) + ' of ' + had.length + what + ' at once, so Moody put them back.';
}
function whyNot(e) { // in words he can use
  var s = e.status;
  if (s === 401) return 'GitHub no longer accepts this key. Add a new one in Settings.';
  if (e.rest || s === 429) return 'GitHub asks for a short break. Moody tries again by itself.';
  if (s === 403 || s === 404) return 'This key cannot save to ' + GH_REPO + '. Give it access on GitHub, or add a new key in Settings.';
  return (s ? 'GitHub could not take it just now.' : 'GitHub did not answer.') + ' Moody tries again by itself.';
}
// What could not be saved is tried again: soon at first, then less and less often. A key that does not work waits for him.
function waitsLeft() { return Object.keys(LISTS).some(function(f) { return leftOn(f).length || !loaded(f); }); }
function unfinished() { return !STORE_OK || waitsLeft() || Object.keys(UNSAVED).length > 0; }
function tryLater(stop) { clearTimeout(_againTimer); if (!stop) _againTimer = setTimeout(catchUp, Math.min(6e5, 3e4 * Math.pow(2, _again++))); }
function catchUp() {
  clearTimeout(_againTimer);
  if (!STORE_OK) { connect(); return Promise.resolve(); }
  return (waitsLeft() ? refreshLists().catch(function(e) { console.warn('refresh failed', e); }) : Promise.resolve()).then(function() {
    if (Object.keys(UNSAVED).length) return send();
    if (unfinished()) tryLater();
  });
}
// What would be lost if this device forgot everything now, in words. '' when nothing would.
function notYet() {
  var n = { photo: {}, board: {}, 'round of Connect': {} };
  [{ d: UNSAVED }].concat(LEFT).forEach(function(r) { [['posts.json', 'photo'], ['trash.json', 'photo'], ['boards.json', 'board'], ['links.json', 'round of Connect']].forEach(function(x) { Object.keys(r.d[x[0]] || {}).forEach(function(k) { n[x[1]][k] = true; }); }); });
  return Object.keys(n).map(function(k) { var c = Object.keys(n[k]).length; return c ? c + ' ' + (c === 1 ? k : k === 'round of Connect' ? 'rounds of Connect' : k + 's') : ''; }).filter(Boolean).join(' and ');
}
// Leaving Moody: what waits goes out now. Coming back: what changed elsewhere comes in.
document.addEventListener('visibilitychange', function() {
  if (document.visibilityState !== 'hidden') { backAgain(); return; }
  saveMarks(); if (_linkTimer) syncLinks(); if (_seenTimer) keepSeen(); if (_useTimer && Date.now() - _useSentAt > 6e4) syncUse();
  send();
});
window.addEventListener('pageshow', function(e) { if (e.persisted) location.reload(); }); // the browser brought back an old page as it was, without its lock
window.addEventListener('focus', backAgain);
window.addEventListener('online', backAgain);

function syncPostsToGitHub() { scheduleVectors(); return save('posts.json'); }
function saveBoards(b) { BOARDS = b; return save('boards.json'); }

// SHARE INBOX: the iPhone Shortcut drops images in inbox/ and a job in the moody-data repo
// tags and files them (tools/import_inbox.py there), so Moody never has to stay open.
// Here we only say what is on its way and pick up new photos while the app is on screen.
var _inboxBusy = false, _inboxAt = 0, _inboxTimer = null, _inboxSince = 0;
async function checkInbox() {
  clearTimeout(_inboxTimer);
  if (!STORE_OK || _inboxBusy || !loaded('posts.json')) return;
  _inboxBusy = true; _inboxAt = Date.now();
  try {
    var l = await timed(15000, function(signal) { return fetch(ghUrl('inbox'), { headers: ghHeaders(), cache: 'no-store', signal: signal }); });
    var files = l.ok ? (await l.json()).filter(function(f) { return f.type === 'file'; }).map(function(f) { return f.name; }) : [];
    var n = files.reduce(function(t, f) { var z = f.match(/^batch-.*-(\d+)\.zip$/i); return t + (z ? +z[1] : /\.(jpe?g|png|webp|zip)$/i.test(f) ? 1 : 0); }, 0);
    var added = Date.now() - _lookedAt > 5000 ? await refreshLists() : 0, web = l.ok || l.status === 404 ? webDone(files) : '', coming = Object.keys(webWaiting()).length;
    if (web) toast(web + (added ? ' Find them in Sort or on their board.' : ''), 8000);
    else if (n && !added && !_inboxSince) toast(n + ' shared ' + (n === 1 ? 'photo is' : 'photos are') + ' being added. You can close Moody.', 7000);
    var untagged = SEED_POSTS.filter(function(p) { return p.needs_tags && Date.now() - savedAt(p) < 36e5; }).length;
    _inboxSince = n || coming || untagged ? _inboxSince || Date.now() : 0;
    // Look again while some are waiting, for up to 15 minutes.
    if ((n || coming || untagged) && Date.now() - _inboxSince < 9e5) _inboxTimer = setTimeout(function() { if (document.visibilityState === 'visible') checkInbox(); }, 30000);
  } catch(e) { console.warn('inbox check failed', e); }
  finally { _inboxBusy = false; }
}
function backAgain() {
  if (document.visibilityState !== 'visible') return;
  _again = 0;
  if (!STORE_OK) { if (postsReady && getGhToken()) connect(); return; }
  if (!_inboxBusy) (Date.now() - _inboxAt > 20000 ? checkInbox() : Date.now() - _lookedAt > 3000 ? refreshLists() : Promise.resolve()).catch(function(e) { console.warn('refresh failed', e); }).then(catchUp);
}

// PREVIEWS: a 480px copy for grids. Anything without one falls back to the full image.
function thumbUrl(post) {
  if (LOCAL_IMG[post.id]) return LOCAL_IMG[post.id];
  return post.thumb ? post.thumb + '?v=' + (post.rev || post.id) : bustUrl(post);
}
function useThumb(img, post) {
  img.addEventListener('error', function once() { img.removeEventListener('error', once); if (post.thumb) img.src = bustUrl(post); });
  img.src = getCrop(post.id) || thumbUrl(post);
}
var COLOR_HEX = { red: '#b3261e', orange: '#d9772b', yellow: '#e3c23c', green: '#4f7d4a', blue: '#3c64a0', purple: '#75528f', pink: '#dd9cb0', brown: '#7a5638', black: '#1a1a1a', gray: '#8f8f8f', white: '#fafafa' };
function colorName(r, g, b) {
  var mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 510, d = mx - mn;
  if (mx < 45) return 'black';
  var s = d / 255 / (1 - Math.abs(2 * l - 1) || 1);
  if (s < 0.14 || d < 18) return l > 0.86 ? 'white' : l < 0.16 ? 'black' : 'gray';
  var h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h *= 60;
  if (h < 15 || h >= 345) return l > 0.68 ? 'pink' : 'red';
  if (h < 45) return l < 0.42 || s < 0.4 ? 'brown' : 'orange';
  if (h < 68) return l < 0.28 ? 'brown' : 'yellow';
  if (h < 168) return 'green';
  if (h < 255) return 'blue';
  if (h < 295) return 'purple';
  return 'pink';
}
// OKLab: a color space where distance is close to how different two colors look.
function oklab(r, g, b) {
  var q = [r, g, b].map(function(c) { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); });
  var l = Math.cbrt(0.4122214708 * q[0] + 0.5363325363 * q[1] + 0.0514459929 * q[2]), m = Math.cbrt(0.2119034982 * q[0] + 0.6806995451 * q[1] + 0.1073969566 * q[2]), s = Math.cbrt(0.0883024619 * q[0] + 0.2817188376 * q[1] + 0.6299787005 * q[2]);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
function hexLab(h) { var n = parseInt(h.replace('#', ''), 16); return oklab(n >> 16, n >> 8 & 255, n & 255); }
// Up to 8 colors with how much of the photo each covers. Same steps as tools/import_inbox.py in the data repo.
function palette(px) {
  var bins = {}, out = [], total = px.length / 4;
  for (var i = 0; i < px.length; i += 4) {
    var k = (px[i] >> 5) * 64 + (px[i + 1] >> 5) * 8 + (px[i + 2] >> 5), v = bins[k] = bins[k] || [0, 0, 0, 0];
    v[0]++; v[1] += px[i]; v[2] += px[i + 1]; v[3] += px[i + 2];
  }
  Object.keys(bins).sort(function(a, b) { return bins[b][0] - bins[a][0] || a - b; }).forEach(function(k) {
    var v = bins[k], rgb = [1, 2, 3].map(function(j) { return Math.floor(v[j] / v[0] + 0.5); }), lab = oklab(rgb[0], rgb[1], rgb[2]);
    var near = out.find(function(o) { return Math.pow(o.lab[0] - lab[0], 2) + Math.pow(o.lab[1] - lab[1], 2) + Math.pow(o.lab[2] - lab[2], 2) < 0.0064; });
    if (near) near.n += v[0]; else out.push({ n: v[0], rgb: rgb, lab: lab });
  });
  return out.sort(function(a, b) { return b.n - a.n; }).map(function(o) {
    return [o.rgb.map(function(c) { return ('0' + c.toString(16)).slice(-2); }).join(''), Math.floor(100 * o.n / total + 0.5)];
  }).filter(function(o) { return o[1] >= 2; }).slice(0, 8);
}
// One pass over the cleaned photo gives both the preview file and its main colors.
function photoExtras(file) {
  return new Promise(function(resolve) {
    var url = URL.createObjectURL(file), img = new Image();
    img.onerror = function() { URL.revokeObjectURL(url); resolve({ thumb: null, colors: [] }); };
    img.onload = function() {
      var s = Math.min(1, 480 / img.naturalWidth), c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * s)); c.height = Math.max(1, Math.round(img.naturalHeight * s));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      var k = document.createElement('canvas'); k.width = k.height = 48;
      var kx = k.getContext('2d'); kx.drawImage(c, 0, 0, 48, 48);
      var px = kx.getImageData(0, 0, 48, 48).data, n = {}, total = 48 * 48;
      for (var i = 0; i < px.length; i += 4) { var nm = colorName(px[i], px[i + 1], px[i + 2]); n[nm] = (n[nm] || 0) + 1; }
      var colors = Object.keys(n).filter(function(x) { return n[x] / total >= 0.08; }).sort(function(a, b) { return n[b] - n[a]; }).slice(0, 4);
      URL.revokeObjectURL(url);
      c.toBlob(function(b) { resolve({ thumb: b, colors: colors, pal: palette(px), ratio: Math.round(c.height / c.width * 1000) / 1000 }); }, 'image/jpeg', 0.75);
    };
    img.src = url;
  });
}
// Writes or replaces a preview. A failure never blocks the photo itself.
async function putThumb(id, blob) {
  var token = getGhToken();
  if (!blob || !token) return '';
  try {
    var path = 'thumbs/' + id + '.jpg', body = { message: 'Add preview ' + id, content: await fileToB64(blob) };
    await timed(60000, async function(signal) {
      var cur = await fetch(ghUrl(path), { headers: ghHeaders(), cache: 'no-store', signal: signal }), r;
      if (cur.ok) body.sha = (await cur.json()).sha;
      r = await fetch(ghUrl(path), { method: 'PUT', headers: { 'Authorization': 'token ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: signal });
      if (!r.ok) throw refused(r);
    });
    return 'https://raw.githubusercontent.com/' + GH_USER + '/' + GH_REPO + '/main/' + path;
  } catch(e) { console.warn('preview not saved for', id, e); return ''; }
}
var CLOSE = 0.12; // photos under this are 'further away'
var _palLab = {};
function colorScore(p, want) {
  var pal = p.pal && p.pal.length ? p.pal : (p.colors || []).map(function(c, i) { return [COLOR_HEX[c].slice(1), [40, 25, 15, 10][i]]; }), c = Math.hypot(want[1], want[2]), s = 0;
  // Soft colors sit close to gray, so they need a tighter match than strong ones. Lightness counts less: a darker blue is still blue.
  var hue = c > 0.03 ? Math.max(0.035, Math.min(0.12, 0.55 * c)) : 0.045, light = c > 0.03 ? 0.19 : 0.085;
  pal.forEach(function(x) {
    var lab = _palLab[x[0]] || (_palLab[x[0]] = hexLab(x[0])), dl = lab[0] - want[0], da = lab[1] - want[1], db = lab[2] - want[2];
    s += x[1] / 100 * Math.exp(-(dl * dl) / (light * light) - (da * da + db * db) / (hue * hue));
  });
  return s;
}
function byColor(posts) {
  return posts.map(function(p, i) { return { p: p, s: colorOf(p), i: i }; }).sort(function(a, b) { return b.s - a.s || b.i - a.i; });
}

// SEARCH BY MEANING: one small vector per photo, kept in data/vectors.json.
var VECS = [], _vecTimer = null, _vecCache = {}, _queryCache = {};
function vecText(p) {
  return [p.description, p.caption, (p.visual_tags || []).join(', '), p.purpose, p.notes, (p.image_text || '').slice(0, 200)].filter(Boolean).join('. ');
}
function strHash(s) { var h = 5381; for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0; return h.toString(36); }
function packVec(v) {
  var m = v.reduce(function(a, x) { return Math.max(a, Math.abs(x)); }, 1e-9), s = '';
  v.forEach(function(x) { s += String.fromCharCode(Math.round(x / m * 127) & 255); });
  return btoa(s);
}
function unitVec(a) { var n = Math.sqrt(a.reduce(function(t, x) { return t + x * x; }, 0)) || 1; return a.map(function(x) { return x / n; }); }
function vecOf(id) {
  var e = _vecIndex[id];
  if (!e) return null;
  if (!_vecCache[e.v]) _vecCache[e.v] = unitVec(Array.from(atob(e.v), function(c) { var x = c.charCodeAt(0); return x > 127 ? x - 256 : x; }));
  return _vecCache[e.v];
}
var _vecIndex = {};
function indexVecs() { _vecIndex = {}; VECS.forEach(function(e) { _vecIndex[e.id] = e; }); }
function dot(a, b) { var t = 0; for (var i = 0; i < a.length; i++) t += a[i] * b[i]; return t; }
async function embedTexts(texts) {
  var r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:batchEmbedContents', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': getGeminiKey() },
    body: JSON.stringify({ requests: texts.map(function(t) { return { model: 'models/gemini-embedding-2', content: { parts: [{ text: t }] }, output_dimensionality: 256 }; }) })
  });
  var d = await r.json();
  if (!r.ok || !d.embeddings || d.embeddings.length !== texts.length) throw new Error('embedding failed (HTTP ' + r.status + ')' + (d.error ? ': ' + d.error.message : ''));
  return d.embeddings.map(function(e) { return e.values; });
}
function scheduleVectors() { clearTimeout(_vecTimer); _vecTimer = setTimeout(updateVectors, 2500); }
var _vecBusy = false;
async function updateVectors() {
  if (!loaded('vectors.json') || !loaded('posts.json') || !getGhToken() || !getGeminiKey()) return;
  if (_vecBusy) return scheduleVectors();
  var live = {};
  SEED_POSTS.forEach(function(p) { live[p.id] = true; });
  var todo = SEED_POSTS.filter(function(p) { var t = vecText(p), e = _vecIndex[p.id]; return t && (!e || e.h !== strHash(t)); }).slice(0, 50);
  var gone = VECS.some(function(e) { return !live[e.id]; });
  if (!todo.length) return; // removed photos are cleaned out with the next real change
  _vecBusy = true;
  try {
    var texts = todo.map(vecText);
    var vs = await embedTexts(texts.map(function(t) { return 'title: none | text: ' + t; }));
    var fresh = {};
    todo.forEach(function(p, i) { fresh[p.id] = { id: p.id, h: strHash(texts[i]), v: packVec(vs[i]) }; });
    VECS = VECS.filter(function(e) { return live[e.id] && !fresh[e.id]; }).concat(Object.keys(fresh).map(function(k) { return fresh[k]; }));
    indexVecs();
    var r = await save('vectors.json');
    if (!r.ok) console.warn('meaning index not saved', r.reason);
    else if (todo.length === 50) scheduleVectors();
  } catch(e) { console.warn('meaning index update failed', e); }
  _vecBusy = false;
}

// SEARCH SECTIONS: exact matches first, then linked words, then close in meaning.
function words(s) { return String(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean); }
function linkedMatches(term, skip) {
  var ts = words(term);
  if (!ts.length) return [];
  return getAllPosts().filter(function(p) {
    if (skip[p.id] || !passesFilters(p)) return false;
    var link = {}; (p.linked || []).forEach(function(w) { words(w).forEach(function(x) { link[x] = true; }); });
    return ts.some(function(t) { return link[t]; }) && ts.every(function(t) { return link[t] || match(p, t); });
  }).reverse();
}
function latelyOn() { return localStorage.getItem('m2_lately_off') !== '1'; }
function getSearches() { try { return JSON.parse(localStorage.getItem('m2_searches') || '[]'); } catch(e) { return []; } }
function rememberSearch(t) {
  var s = getSearches().filter(function(x) { return x !== t; }).concat(t).slice(-8);
  keep('m2_searches', JSON.stringify(s));
}
// What he opened, placed, liked and searched for in the last two weeks adds up to one picture of his interest, and every photo is
// held against it, by meaning first and by words second. A wave of one kind counts as one interest, not as hundreds of photos.
function latelyScores(pool) {
  var now = Date.now(), DAY = 864e5, log = getLog(), all = getAllPosts(), tags = tagVectors(all), of = kindOf(), seeds = {}, many = {}, opened = {}, mix = null, wants = {}, i, k;
  function add(id, w) {
    var v = vecOf(id), t = tags[id];
    for (k in t) wants[k] = (wants[k] || 0) + t[k] * w;
    if (v) { mix = mix || v.map(function() { return 0; }); for (i = 0; i < v.length; i++) mix[i] += v[i] * w; }
  }
  all.forEach(function(p) {
    var e = log[p.id] || {}, act = Math.max(e.board || 0, e.keep || 0, e.open || 0), w = 0, liked = likedAt(p);
    if (e.open && now - e.open < DAY) opened[p.id] = true;
    if (act && now - act < 14 * DAY) w = (e.board ? 3 : e.keep ? 2 : 1) * (1 - (now - act) / (14 * DAY));
    if (liked) w += 0.3 + 2 * Math.max(0, 1 - (now - liked) / (30 * DAY)); // what he likes keeps counting a little
    if (w > 0) { seeds[p.id] = w; k = of[p.id] || 'none'; many[k] = (many[k] || 0) + 1; }
  });
  Object.keys(seeds).forEach(function(id) { var n = many[of[id] || 'none']; add(id, seeds[id] *= (1 + Math.log(n)) / n); });
  var sum = Object.keys(wants).reduce(function(t, x) { return Math.max(t, wants[x]); }, 0) || 1;
  getSearches().forEach(function(s) { words(s).forEach(function(x) { wants[x] = (wants[x] || 0) + sum * 0.5; }); });
  if (!mix && !Object.keys(wants).length) return spread(pool, of).map(function(p) { return { p: p, s: 0 }; }); // nothing to go on yet
  var len = Math.sqrt(Object.keys(wants).reduce(function(t, x) { return t + wants[x] * wants[x]; }, 0)) || 1;
  return pool.map(function(p) {
    var own = seeds[p.id] || 0, v = vecOf(p.id), t = tags[p.id] || {}, s = 0, m = 0, n = 0, x; // a photo does not count as evidence for itself
    for (k in t) if (wants[k]) s += t[k] * (wants[k] - own * t[k]) / len;
    if (mix && v && v.length === mix.length) { for (i = 0; i < v.length; i++) { x = mix[i] - own * v[i]; m += x * v[i]; n += x * x; } m = m / (Math.sqrt(n) || 1); }
    s = (v ? m : NEAR_ANY) + WORDS * s;
    return { p: p, s: opened[p.id] ? s * 0.4 : s };
  }).sort(function(a, b) { return b.s - a.s; });
}
let postsReady = false;
function isHeld(p) { return !!(p.archived && p.archived.length); }
function getAllPosts() {
  return archiveOpen || !SEED_POSTS.some(isHeld) ? SEED_POSTS : SEED_POSTS.filter(function(p) { return !isHeld(p); });
}
function escHtml(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function(c) { return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function ghMapOf(arr, keyFn) { var m = {}; (arr || []).forEach(function(it) { m[String(keyFn(it))] = JSON.stringify(it); }); return m; }
function ghMerge3(baseMap, local, remote, keyFn, both, old) { // old: the local changes are from an earlier visit, so where both changed the same thing the remote one is newer
  var localMap = {}; local.forEach(function(it) { localMap[String(keyFn(it))] = it; });
  var remoteKeys = {}; var out = [];
  remote.forEach(function(r) {
    var k = String(keyFn(r)); remoteKeys[k] = true;
    if (Object.prototype.hasOwnProperty.call(localMap, k)) {
      var l = localMap[k];
      var localUnchanged = (k in baseMap) && JSON.stringify(l) === baseMap[k];
      out.push(localUnchanged ? r : both ? k in baseMap && !old ? both(JSON.parse(baseMap[k]), l, r) : both(k in baseMap ? JSON.parse(baseMap[k]) : {}, r, l) : l); // new on both sides: together
    } else if (!(k in baseMap) || ((!both || (old && r.postIds)) && JSON.stringify(r) !== baseMap[k])) {
      out.push(r); // added on another device, or replaced there: a photo deleted, brought back here and deleted there again. A board someone worked on since stays
    } // else: deleted on this device -> drop
  });
  local.forEach(function(l) {
    var k = String(keyFn(l));
    if (remoteKeys[k]) return;
    if (!(k in baseMap)) out.push(l); // added on this device
    else if (JSON.stringify(l) !== baseMap[k] && !(old && both === mergePost)) out.push(l); // edited here, deleted elsewhere: keep. Not for a photo from an earlier visit: it is in the trash
  });
  return out;
}
// Same photo changed in two places (tags arriving while a note is written): keep both changes.
function mergePost(base, local, remote) {
  var out = Object.assign({}, remote);
  Object.keys(Object.assign({}, base, local)).forEach(function(k) {
    if (JSON.stringify(local[k]) === JSON.stringify(base[k])) return;
    if (k in local) out[k] = local[k]; else delete out[k];
  });
  return out;
}
// Same board changed in two places: keep the photos added and removed on both sides.
function mergeBoard(base, local, remote) {
  var out = Object.assign({}, remote);
  Object.keys(Object.assign({}, base, local)).forEach(function(k) {
    if (JSON.stringify(local[k]) === JSON.stringify(base[k])) return; // not changed here
    if (k in local) out[k] = local[k]; else delete out[k];
  });
  // Lists of photos merge one photo at a time, so two devices never undo each other.
  function ids(was, mine, theirs) {
    was = was || []; mine = mine || []; theirs = theirs || [];
    var r = theirs.filter(function(id) { return mine.indexOf(id) >= 0 || was.indexOf(id) < 0; });
    mine.forEach(function(id) { if (was.indexOf(id) < 0 && r.indexOf(id) < 0) r.push(id); });
    return r;
  }
  out.postIds = ids(base.postIds, local.postIds, remote.postIds);
  ['pins', 'notFit', 'passed'].forEach(function(k) { if (base[k] || local[k] || remote[k]) out[k] = ids(base[k], local[k], remote[k]); });
  if (base.groups || local.groups || remote.groups) {
    var by = function(list, id) { return (list || []).find(function(g) { return g.id === id; }); };
    out.groups = (remote.groups || []).filter(function(g) { return by(local.groups, g.id) || !by(base.groups, g.id); }).map(function(g) {
      var l = by(local.groups, g.id), b = by(base.groups, g.id) || {};
      if (!l) return g;
      var m = Object.assign({}, g);
      Object.keys(Object.assign({}, b, l)).forEach(function(k) { if (JSON.stringify(l[k]) !== JSON.stringify(b[k])) { if (k in l) m[k] = l[k]; else delete m[k]; } });
      ['ids', 'pins', 'passed'].forEach(function(k) { if (k === 'ids' || b[k] || l[k] || g[k]) m[k] = ids(b[k], l[k], g[k]); });
      return m;
    });
    (local.groups || []).forEach(function(g) { if (!by(base.groups, g.id) && !by(out.groups, g.id)) out.groups.push(g); });
  }
  if (local.lastAddedAt || remote.lastAddedAt) out.lastAddedAt = Math.max(local.lastAddedAt || 0, remote.lastAddedAt || 0);
  return out;
}
function _postKey(p) { return p.id; }
function _boardKey(b) { return b.id; }
function _trashKey(t) { return t.post ? t.post.id : t.deletedAt; }
function getCrops() { try { return JSON.parse(localStorage.getItem('m2_crops') || '{}'); } catch(e) { return {}; } }
function getCrop(id) { return getCrops()[id] || null; }

var BOARDS = [];
function getBoards() { return BOARDS; }

// ── RECENTLY DELETED ─────────────────────────────────────────────────────────
var TRASH = [], TRASH_TTL_MS = 7 * 24 * 3600 * 1000;
function isExpired(t) { return Date.now() - (t.deletedAt || 0) > TRASH_TTL_MS; }
function inTrash(id) { return TRASH.find(function(t) { return t.post && !t.gone && t.post.id === id; }); }
// The one true delete path: out of the collection and every board, into the trash, saved together.
// The image file stays until the trash lets go of it, so the picture still shows there and coming back is simple.
function trashPost(postId) {
  var post = SEED_POSTS.find(function(p) { return p.id === postId; });
  if (!post) return Promise.resolve({ ok: false, reason: 'Post not found.' });
  var boardIds = getBoards().filter(function(b) { return (b.postIds || []).indexOf(postId) >= 0; }).map(function(b) { return b.id; });
  SEED_POSTS = SEED_POSTS.filter(function(p) { return p.id !== postId; });
  getBoards().forEach(function(b) { b.postIds = (b.postIds || []).filter(function(pid) { return pid !== postId; }); });
  deleteCrop(postId);
  TRASH = TRASH.filter(function(t) { return !t.post || t.post.id !== postId; }).concat({ post: post, boardIds: boardIds, deletedAt: Date.now() });
  return save('posts.json', 'boards.json', 'trash.json');
}
function restoreFromTrash(postId) {
  var entry = inTrash(postId);
  if (!entry) return Promise.resolve({ ok: false, reason: 'Not in trash.' });
  TRASH = TRASH.filter(function(t) { return t !== entry; });
  if (!SEED_POSTS.some(function(p) { return p.id === postId; })) SEED_POSTS.push(entry.post);
  getBoards().forEach(function(b) { if ((entry.boardIds || []).indexOf(b.id) >= 0 && (b.postIds = b.postIds || []).indexOf(postId) < 0) b.postIds.push(postId); });
  return save('posts.json', 'boards.json', 'trash.json');
}
// For good: the entry first, then the files, so a photo is never listed without its picture. If it was the newest photo of all, its
// number stays behind as an entry that is not shown. Pictures are kept by number, so the next photo must not get the same one.
function topId(posts) { return posts.reduce(function(m, p) { return Math.max(m, p && parseInt(p.id, 10) || 0); }, 1999); } // the old archive used numbers below 2000
function postOf(t) { return t.post; }
function emptyTrash(gone) {
  var rest = TRASH.filter(function(t) { return gone.indexOf(t) < 0; }), top = topId(SEED_POSTS.concat(rest.map(postOf))), last = topId(gone.map(postOf));
  TRASH = last > top ? rest.concat({ post: { id: String(last) }, gone: true, deletedAt: Date.now() }) : rest;
  gone.forEach(function(t) { GONE = GONE.concat(filesOf(t.post)); }); keepGone();
  return save('trash.json');
}
function deleteForeverFromTrash(postId) { var t = inTrash(postId); return t ? emptyTrash([t]) : Promise.resolve({ ok: false, reason: 'Not in trash.' }); }
// At every start: what has been in the trash for seven days goes, and a number that a newer photo has passed.
function purgeExpiredTrash() {
  var top = topId(SEED_POSTS), old = TRASH.filter(function(t) { return t.gone ? topId([t.post]) < top : isExpired(t); });
  if (old.length) return emptyTrash(old);
  return GONE.length ? clearFiles() : Promise.resolve();
}
async function ghApi(path, body, method) {
  return timed(60000, async function(signal) {
    var r = await fetch(REPO_API + '/' + path, { method: method || (body ? 'POST' : 'GET'), headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()), cache: 'no-store', body: body ? JSON.stringify(body) : undefined, signal: signal });
    if (!r.ok) throw refused(r);
    return r.json();
  });
}
// The files of photos that are gone for good leave the storage, all in one save. What is still to go is remembered until it is
// done. A file goes only when GitHub's own lists, looked at just now, have no photo that uses it.
var GONE = [];
try { GONE = JSON.parse(localStorage.getItem('m2_gone') || '[]'); } catch(e) {}
function keepGone() { try { if (GONE.length) localStorage.setItem('m2_gone', JSON.stringify(GONE)); else localStorage.removeItem('m2_gone'); } catch(e) { console.warn('no room to remember which files go', e); } }
function filesOf(p) { return p ? [p.image, p.thumb, p.original].map(function(u) { var m = u && u.match(/\/((?:images|thumbs|originals)\/[^\/?#]+)/); return m && m[1]; }).filter(Boolean) : []; }
function clearFiles() {
  return ghSerialize(async function() {
    var used = {}, want = {}, todo = GONE.slice();
    await askFor(['posts.json', 'trash.json']);
    if (!todo.length || !GH_BASE['posts.json'].sha || UNSAVED['posts.json'] || UNSAVED['trash.json']) return;
    SEED_POSTS.concat(TRASH.map(postOf)).forEach(function(p) { filesOf(p).forEach(function(f) { used[f] = true; }); });
    todo.forEach(function(f) { if (!used[f]) want[f] = true; });
    for (var tries = 0; tries < 4; tries++) {
      var at = (await ghApi('git/ref/heads/main')).object.sha, tree = (await ghApi('git/commits/' + at)).tree.sha, dirs = (await ghApi('git/trees/' + tree)).tree, gone = [];
      for (var d of dirs) if (/^(images|thumbs|originals)$/.test(d.path)) (await ghApi('git/trees/' + d.sha)).tree.forEach(function(f) { if (want[d.path + '/' + f.path]) gone.push({ path: d.path + '/' + f.path, mode: '100644', type: 'blob', sha: null }); });
      if (gone.length) {
        var t = await ghApi('git/trees', { base_tree: tree, tree: gone }), c = await ghApi('git/commits', { message: 'Remove ' + gone.length + (gone.length === 1 ? ' file' : ' files') + ' of photos deleted for good', tree: t.sha, parents: [at] });
        try { await ghApi('git/refs/heads/main', { sha: c.sha }, 'PATCH'); } catch(e) { if (e.status !== 422 && e.status !== 409) throw e; await lbDelay(ghBackoff(tries)); continue; } // something else was saved in between
      }
      GONE = GONE.filter(function(f) { return todo.indexOf(f) < 0; }); keepGone(); return;
    }
  }).catch(function(e) { console.warn('photo files not removed yet', e); }); // a leftover file is invisible in Moody
}

function siteName(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch(e) { return 'the page'; } }
function isWeb(u) { return /^https?:\/\//i.test(u); }
function webWaiting() { try { return JSON.parse(localStorage.getItem('m2_web_wait') || '{}'); } catch(e) { return {}; } }
async function photoBlob(p, original) {
  var src = original ? p.original : bustUrl(p), m = src.match(/\/main\/((?:images|originals)\/[^?#]+)/);
  var u = !/^(blob|data):/.test(src) && m ? await directPhoto(src, m[1]).catch(function(e) { delete _direct[src]; throw e; }) : src;
  return (await fetch(u)).blob();
}
function photoName(p) { return fileName((p.visual_tags || []).slice(0, 3).join(' ') || 'photo') + ' ' + p.id; }
// Photos one after another, so a big board does not fill the phone's memory at once.
async function photoFiles(posts, tell, original) {
  var out = [], lost = 0;
  for (var i = 0; i < posts.length; i++) {
    tell('Getting photo ' + (i + 1) + ' of ' + posts.length + '…');
    try { var b = await photoBlob(posts[i], original), png = b.type === 'image/png' || /\.png/i.test(posts[i].image || ''); out.push(new File([b], (posts.length > 1 ? ('00' + (i + 1)).slice(-3) + ' ' : '') + photoName(posts[i]) + (png ? '.png' : '.jpg'), { type: png ? 'image/png' : 'image/jpeg' })); }
    catch(e) { lost++; }
  }
  if (!out.length || lost) throw new Error((lost || 'No') + ' of ' + posts.length + ' photos did not load. Check your connection and try again.');
  return out;
}
// A plain .zip. Photos are already compressed, so they go in as they are.
async function zipFiles(files, name) {
  var T = zipFiles.t; if (!T) { T = zipFiles.t = []; for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; T[n] = c >>> 0; } }
  var out = [], dir = [], at = 0, size = 0;
  for (var i = 0; i < files.length; i++) {
    var d = new Uint8Array(await files[i].arrayBuffer()), nm = new TextEncoder().encode(files[i].name), crc = 0xFFFFFFFF;
    for (var j = 0; j < d.length; j++) crc = T[(crc ^ d[j]) & 255] ^ (crc >>> 8);
    crc = (crc ^ 0xFFFFFFFF) >>> 0;
    var shared = function(v, o) { v.setUint16(o, 20, true); v.setUint16(o + 2, 0x800, true); v.setUint16(o + 8, 0x21, true); v.setUint32(o + 10, crc, true); v.setUint32(o + 14, d.length, true); v.setUint32(o + 18, d.length, true); v.setUint16(o + 22, nm.length, true); };
    var a = new DataView(new ArrayBuffer(30)); a.setUint32(0, 0x04034b50, true); shared(a, 4);
    var b = new DataView(new ArrayBuffer(46)); b.setUint32(0, 0x02014b50, true); b.setUint16(4, 20, true); shared(b, 6); b.setUint32(42, at, true);
    out.push(a.buffer, nm, d); dir.push(b.buffer, nm); at += 30 + nm.length + d.length; size += 46 + nm.length;
  }
  var e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, at, true);
  return new File(out.concat(dir, [e.buffer]), name, { type: 'application/zip' });
}
// Groups become sections. Without one, everything is a single section.
function boardParts(board, gid) {
  var byId = {}, inAny = {}, parts = [];
  getAllPosts().forEach(function(p) { if ((board.postIds || []).indexOf(p.id) >= 0) byId[p.id] = p; });
  (function walk(up, seen) {
    subGroups(board, up).forEach(function(g) {
      if (seen.indexOf(g.id) >= 0) return;
      var kids = subGroups(board, g.id).reduce(function(l, k) { return l.concat(k.ids); }, []), mine = g.ids.filter(function(id, i) { return byId[id] && kids.indexOf(id) < 0 && g.ids.indexOf(id) === i; });
      g.ids.forEach(function(id) { inAny[id] = true; });
      if ((!gid || groupPath(board, g.id).some(function(x) { return x.id === gid; })) && mine.length) parts.push({ name: groupPath(board, g.id).map(function(x) { return x.name; }).join(' \u203a '), posts: mine.map(function(id) { return byId[id]; }) });
      walk(g.id, seen.concat(g.id));
    });
  })(null, []);
  if (!gid) { var rest = board.postIds.filter(function(id) { return byId[id] && !inAny[id]; }).map(function(id) { return byId[id]; }); if (rest.length) parts.push({ name: parts.length ? 'More' : '', posts: rest }); }
  return parts;
}
function groupOf(board, id) { return (board.groups || []).find(function(g) { return g.id === id; }); }
function parentOf(board, g) { return g.parent && g.parent !== g.id && groupOf(board, g.parent) ? g.parent : null; }
function groupPath(board, id) { // from the top down, safe if two devices ever make a loop
  var out = [], g = groupOf(board, id);
  while (g && out.indexOf(g) < 0) { out.unshift(g); g = groupOf(board, parentOf(board, g)); }
  return out;
}
function subGroups(board, id) {
  var l = (board.groups || []).filter(function(g) { return parentOf(board, g) === (id || null); });
  return l.filter(function(g) { return g.pinned; }).concat(l.filter(function(g) { return !g.pinned; }));
}

// Photos that share what is particular to this board. A tag counts more when it is common here and rare elsewhere.
function suggestPhotosForBoard(board, n) {
  var all = getAllPosts(), inB = {}, no = {}, df = {}, bf = {};
  (board.postIds || []).forEach(function(id) { inB[id] = true; });
  (board.notFit || []).forEach(function(id) { no[id] = true; });
  var mine = all.filter(function(p) { return inB[p.id]; });
  if (mine.length < 3) return [];
  function tags(p) { return Array.from(new Set((p.visual_tags || []).concat(p.hashtags || []).map(function(t) { return String(t).toLowerCase(); }))); }
  all.forEach(function(p) { tags(p).forEach(function(t) { df[t] = (df[t] || 0) + 1; if (inB[p.id]) bf[t] = (bf[t] || 0) + 1; }); });
  var mix = null;
  mine.forEach(function(p) { var v = vecOf(p.id); if (v) { mix = mix || v.map(function() { return 0; }); v.forEach(function(x, i) { mix[i] += x; }); } });
  if (mix) mix = unitVec(mix);
  function score(p, member) {
    var s = 0, ts = tags(p), v = vecOf(p.id);
    ts.forEach(function(t) {
      var b = (bf[t] || 0) - (member ? 1 : 0); // a member is no evidence for itself
      if (b < 2) return;
      var lift = (b / mine.length) / (df[t] / all.length);
      if (lift > 1) s += Math.log(lift) * Math.sqrt(b / mine.length);
    });
    return s / Math.sqrt(Math.max(4, ts.length)) + (mix && v && v.length === mix.length ? dot(mix, v) * 0.5 : 0);
  }
  // Shown only when it fits at least as well as a typical photo already here.
  var own = mine.map(function(p) { return score(p, true); }).sort(function(a, b) { return a - b; }), bar = Math.max(0.05, own[Math.floor(own.length / 2)]);
  return all.filter(function(p) { return !inB[p.id] && !no[p.id]; }).map(function(p) { return { p: p, s: score(p, false) }; })
    .filter(function(x) { return x.s >= bar; }).sort(function(a, b) { return b.s - a.s; }).slice(0, n || 12).map(function(x) { return x.p; });
}
// CONNECT: sixteen photos, he taps the ones that belong together. Each round is kept in data/links.json.
var LINKS = [], _linkMap = null, _linkRound = null, _linkTimer = null, _linkSeen = {};
function syncLinks() { clearTimeout(_linkTimer); _linkTimer = null; return save('links.json').then(function(r) { if (!r.ok) notSynced(r.reason); return r; }); }
// How strongly two photos were tied by hand: up when picked together, slightly down when one was picked and the other passed over.
function linkMap() {
  if (_linkMap) return _linkMap;
  var m = {};
  function add(a, b, v) { var x = m[a] = m[a] || {}; x[b] = Math.max(-0.4, Math.min(1.5, (x[b] || 0) + v)); }
  LINKS.forEach(function(l) {
    var on = {}, w = 2 / Math.max(2, Math.sqrt(l.picked.length + 2)); // three of a kind says more than twelve
    l.picked.forEach(function(i) { on[i] = true; });
    l.picked.forEach(function(a) { l.shown.forEach(function(b) { if (a === b) return; if (on[b]) add(a, b, w); else { add(a, b, -0.08); add(b, a, -0.08); } }); });
  });
  return _linkMap = m;
}

// THE WEB. Every photo sits near what it relates to: shared rare tags, meaning, color, his boards and groups, and
// what he tied together in Connect. A photo that fits several groups is pulled by all of them and lands in between.
var TILE = 40, MAP = null, mapScope = {}, _mapFrom = null, _mapCache = {}, _view = { x: 0, y: 0, k: 1 }, _mapPick = null, _mapRun = null, _mapTick = 0, _mapJob = 0;
function mapLayout(pl) {
  var P = pl.posts, n = P.length, S = new Float32Array(n * n), i, j, k, tags = tagVectors(getAllPosts()), terms = {}, tie = linkMap(), ix = {};
  P.forEach(function(p, a) { ix[p.id] = a; var v = tags[p.id]; for (var w in v) (terms[w] = terms[w] || []).push([a, v[w]]); });
  Object.keys(terms).forEach(function(w) { var l = terms[w]; for (var a = 0; a < l.length; a++) for (var b = a + 1; b < l.length; b++) S[l[a][0] * n + l[b][0]] += l[a][1] * l[b][1]; });
  var V = P.map(function(p) { var v = vecOf(p.id); return v ? Float32Array.from(v) : null; });
  var L = P.map(function(p) { var t = [0, 0, 0], w = 0; (p.pal || []).forEach(function(x) { var l = _palLab[x[0]] || (_palLab[x[0]] = hexLab(x[0])); for (var q = 0; q < 3; q++) t[q] += l[q] * x[1]; w += x[1]; }); return w ? t.map(function(x) { return x / w; }) : null; });
  for (i = 0; i < n; i++) for (j = i + 1; j < n; j++) {
    var s = S[i * n + j], a = V[i], b = V[j];
    if (a && b && a.length === b.length) { var d = 0; for (k = 0; k < a.length; k++) d += a[k] * b[k]; s += 0.7 * d; }
    if (L[i] && L[j]) { var dl = L[i][0] - L[j][0], da = L[i][1] - L[j][1], db = L[i][2] - L[j][2]; s += 0.2 * Math.exp(-(0.4 * dl * dl + da * da + db * db) / 0.006); }
    S[i * n + j] = S[j * n + i] = s;
  }
  Object.keys(tie).forEach(function(x) { if (ix[x] === undefined) return; Object.keys(tie[x]).forEach(function(y) { if (ix[y] !== undefined) S[ix[x] * n + ix[y]] += 0.5 * tie[x][y]; }); });
  // how well each photo fits each board or group: its five closest members, and a clear lift for already being in it
  var A = pl.at, m = A.length, W = [], mem = A.map(function(x) { return Object.keys(x.on).map(function(id) { return ix[id]; }).filter(function(q) { return q !== undefined; }); });
  for (i = 0; i < n; i++) {
    var fit = [];
    for (j = 0; j < m; j++) {
      var top = [0, 0, 0, 0, 0], c = 0;
      mem[j].forEach(function(q) { if (q === i) return; c++; var x = S[i * n + q]; for (var z = 0; z < 5; z++) if (x > top[z]) { top.splice(z, 0, x); top.pop(); break; } });
      fit.push({ a: j, s: (c ? (top[0] + top[1] + top[2] + top[3] + top[4]) / (c < 5 ? c + 1 : 5) : 0) + (A[j].on[P[i].id] ? 0.16 : 0) });
    }
    fit.sort(function(x, y) { return y.s - x.s; }); fit = fit.slice(0, 5);
    var sum = 0; fit.forEach(function(f) { f.w = Math.exp((f.s - fit[0].s) / 0.075); sum += f.w; }); fit.forEach(function(f) { f.w /= sum; });
    W.push(fit);
  }
  // each photo's closest others
  var near = [];
  for (i = 0; i < n; i++) { var row = []; for (j = 0; j < n; j++) if (j !== i) row.push(j); row.sort(function(x, y) { return S[i * n + y] - S[i * n + x]; }); near.push(row.slice(0, 60)); }
  // boards and groups settle first: related ones side by side
  var X = new Float32Array(n), Y = new Float32Array(n), hub = [], R = Math.sqrt(n) * TILE * 0.62;
  if (m) {
    var T = []; for (i = 0; i < m; i++) T.push(new Float32Array(m));
    W.forEach(function(f) { for (var x = 0; x < f.length; x++) for (var y = x + 1; y < f.length; y++) { var v = f[x].w * f[y].w; T[f[x].a][f[y].a] += v; T[f[y].a][f[x].a] += v; } });
    var size = A.map(function() { return 0; }); W.forEach(function(f) { f.forEach(function(q) { size[q.a] += q.w; }); });
    var order = A.map(function(_, q) { return q; }).sort(function(x, y) { return size[y] - size[x]; });
    order.forEach(function(q, at) { var ang = at * 2.4, rad = R * 0.9 * Math.sqrt(at / m); hub[q] = { x: Math.cos(ang) * rad, y: Math.sin(ang) * rad, r: Math.max(TILE, Math.sqrt(size[q]) * TILE * 0.72) }; });
    for (k = 0; k < 400; k++) {
      var heat = 1 - k / 400;
      for (i = 0; i < m; i++) for (j = i + 1; j < m; j++) {
        var p = hub[i], o = hub[j], dx = o.x - p.x || 0.01, dy = o.y - p.y || 0.01, dist = Math.hypot(dx, dy), want = p.r + o.r + TILE, f = dist < want ? (dist - want) * (k < 300 ? 0.25 : 0.5) : k >= 300 ? 0 : heat * 0.02 * (dist - want) * Math.min(1, 3 * T[i][j] / Math.sqrt((size[i] + 1) * (size[j] + 1))), mi = o.r / (p.r + o.r);
        p.x += dx / dist * f * mi; p.y += dy / dist * f * mi; o.x -= dx / dist * f * (1 - mi); o.y -= dy / dist * f * (1 - mi);
      }
      if (k < 300) hub.forEach(function(h) { h.x *= 1 - 0.012 * heat; h.y *= 1 - 0.008 * heat; });
    }
  }
  // then the photos: pulled by every place they fit and by their closest others, never on top of each other
  function dice(id, salt) { return (parseInt(strHash(salt + id), 36) % 10007) / 10007; }
  var TX = new Float32Array(n), TY = new Float32Array(n);
  for (i = 0; i < n; i++) {
    var ang = dice(P[i].id, 'a') * 6.283, rad = Math.sqrt(dice(P[i].id, 'r')) * R;
    if (m) { W[i].forEach(function(q) { TX[i] += hub[q.a].x * q.w; TY[i] += hub[q.a].y * q.w; }); rad = Math.sqrt(dice(P[i].id, 'r')) * hub[W[i][0].a].r; }
    X[i] = TX[i] + Math.cos(ang) * rad; Y[i] = TY[i] + Math.sin(ang) * rad;
  }
  // First by likeness alone: each photo toward its closest others and away from the rest, held by the places it fits.
  var cell = TILE * 1.16, U = cell * 1.7, seed = 7, steps = 260, q, ex, ey, d2, g;
  function chance() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
  for (k = 0; k < steps; k++) {
    var h = 1 - k / steps, pull = m ? 0.03 : 0.004, rate = U * 0.55 * h;
    for (i = 0; i < n; i++) {
      X[i] += (TX[i] - X[i]) * pull; Y[i] += (TY[i] - Y[i]) * pull;
      for (j = 0; j < 7 && j < near[i].length; j++) {
        q = near[i][j]; ex = (X[q] - X[i]) / U; ey = (Y[q] - Y[i]) / U; d2 = ex * ex + ey * ey; g = Math.min(0.45, 0.5 / (1 + 0.25 * d2)) * rate / (1 + j * 0.25);
        X[i] += ex * g; Y[i] += ey * g; X[q] -= ex * g * 0.5; Y[q] -= ey * g * 0.5;
      }
      for (j = 0; j < 9; j++) {
        q = Math.floor(chance() * n); if (q === i) continue;
        ex = (X[q] - X[i]) / U; ey = (Y[q] - Y[i]) / U; d2 = ex * ex + ey * ey; g = 1.1 / ((0.12 + d2) * (1 + d2)) * rate * n / 9 / 260;
        g = Math.min(g, U * 0.4 / (Math.sqrt(d2) + 0.01)); X[i] -= ex * g; Y[i] -= ey * g;
      }
    }
  }
  // Then room for each one, so none covers another.
  for (k = 0; k < 220; k++) {
    var grid = {}, moved = 0;
    for (i = 0; i < n; i++) { var key = Math.floor(X[i] / cell) + ',' + Math.floor(Y[i] / cell); (grid[key] = grid[key] || []).push(i); }
    for (i = 0; i < n; i++) { var gx = Math.floor(X[i] / cell), gy = Math.floor(Y[i] / cell);
      for (var ux = -1; ux < 2; ux++) for (var uy = -1; uy < 2; uy++) { var l = grid[(gx + ux) + ',' + (gy + uy)]; if (l) for (var z = 0; z < l.length; z++) {
        q = l[z]; if (q <= i) continue; ex = X[q] - X[i] || 0.01 * (q % 3 - 1) + 0.005; ey = Y[q] - Y[i] || 0.01; d2 = Math.hypot(ex, ey); if (d2 >= cell) continue;
        g = (cell - d2) / d2 * 0.5; moved = Math.max(moved, cell - d2); X[i] -= ex * g; Y[i] -= ey * g; X[q] += ex * g; Y[q] += ey * g;
      } }
    }
    if (moved < 2) break;
  }
  // Last, photos trade places whenever that brings closest relatives nearer. The shape stays, the neighbors get better.
  var ties = P.map(function() { return []; });
  for (i = 0; i < n; i++) for (j = 0; j < 10 && j < near[i].length; j++) { q = near[i][j]; g = 1 / (1 + j * 0.12); ties[i].push(q, g); ties[q].push(i, g); }
  function cost(a, x, y, skip) { var t = ties[a], c = 0, e, u, v; for (e = 0; e < t.length; e += 2) if (t[e] !== skip) { u = X[t[e]] - x; v = Y[t[e]] - y; c += t[e + 1] * Math.sqrt(Math.sqrt(u * u + v * v)); } if (m) { u = TX[a] - x; v = TY[a] - y; c += HOLD * Math.sqrt(u * u + v * v) / 10; } return c; }
  var HOLD = 1, turns = n * 600, heat0 = 14;
  for (k = 0; k < turns; k++) {
    i = Math.floor(chance() * n); j = chance() < 0.5 ? near[i][Math.floor(chance() * Math.min(8, near[i].length))] : Math.floor(chance() * n);
    if (chance() < 0.7) { q = near[i][Math.floor(chance() * Math.min(8, near[i].length))]; j = near[q][Math.floor(chance() * near[q].length)]; }
    if (i === j) continue;
    var gain = cost(i, X[i], Y[i], j) + cost(j, X[j], Y[j], i) - cost(i, X[j], Y[j], j) - cost(j, X[i], Y[i], i), warm = heat0 * Math.pow(1 - k / turns, 2);
    if (gain > 0 || (warm > 0.05 && chance() < Math.exp(gain / warm))) { ex = X[i]; ey = Y[i]; X[i] = X[j]; Y[i] = Y[j]; X[j] = ex; Y[j] = ey; }
  }
  var tiles = P.map(function(p, q) { var ra = Math.max(0.5, Math.min(2, ratioOf(p))), w = TILE / Math.sqrt(ra); return { p: p, x: X[q], y: Y[q], w: w, h: w * ra, c: '#' + (((p.pal || [])[0] || ['bbb7b0'])[0]) }; });
  return { tiles: tiles, fit: W, near: near, S: S, n: n, at: A, ix: ix };
}
function postById(id) { return getAllPosts().find(function(p) { return p.id === id; }); }

function match(p, term) {
  var hay = [p.username === 'unknown' ? '' : p.username, p.caption || '', p.notes || '', p.description || '', p.file_name || '', p.name || '', p.kind || '', p.image_text || '', p.purpose || '', p.source || ''].concat(p.colors || []).concat(p.hashtags || []).concat(p.visual_tags || []).concat(p.old_boards || []).join(' ').toLowerCase();
  return term.split(/\s+/).every(function(t) { return hay.indexOf(t) >= 0; });
}

// INTERACTION LOG for randomized feed
function getLog() { try { return JSON.parse(localStorage.getItem('m2_log') || '{}'); } catch(e) { return {}; } }
function logInteraction(id, type) {
  var log = getLog();
  log[id] = log[id] || {};
  log[id][type] = Date.now();
  log[id].score = (log[id].score || 0) + (type === 'open' ? 1 : type === 'board' ? 3 : type === 'upload' ? 5 : type === 'keep' ? 2 : 0);
  keep('m2_log', JSON.stringify(log));
}
// LIKES. One heart, which also steers what Moody suggests.
function likedAt(p) { return Math.max(p.liked || 0, p.fav || 0); } // photos starred in 2.7 count as liked
var _marksTimer = null;
function saveMarks() {
  if (!_marksTimer) return;
  clearTimeout(_marksTimer); _marksTimer = null;
  syncPostsToGitHub().then(function(r) { if (!r.ok) notSynced(r.reason); });
}
// Two thirds of the photos can be one kind, so plain chance looks like no shuffle at all. This draws from each
// board and group in turn by chance, big ones more often but not in proportion.
function kindOf() {
  var of = {};
  liveBoards().forEach(function(b) {
    (b.postIds || []).forEach(function(i) { of[i] = of[i] || b.id; });
    subGroups(b, null).forEach(function(g) { groupAll(b, g.id).forEach(function(i) { if (of[i] === b.id) of[i] = g.id; }); });
  });
  return of;
}
function spread(posts, of) {
  var by = {}, keys, out = [], last = '';
  of = of || kindOf();
  posts.map(function(p) { return { p: p, k: Math.random() }; }).sort(function(a, b) { return a.k - b.k; }).forEach(function(x) { var k = of[x.p.id] || 'none'; (by[k] = by[k] || []).push(x.p); });
  keys = Object.keys(by);
  while (keys.length) {
    var w = keys.map(function(k) { return Math.sqrt(by[k].length) * (k === last ? 0.35 : 1); }), at = Math.random() * w.reduce(function(s, x) { return s + x; }, 0), i = 0;
    while (i < keys.length - 1 && (at -= w[i]) > 0) i++;
    last = keys[i]; out.push(by[last].pop());
    if (!by[last].length) keys.splice(i, 1);
  }
  return out;
}

function bustUrl(post) { if (LOCAL_IMG[post.id]) return LOCAL_IMG[post.id]; return post.image ? post.image + '?v=' + (post.rev || post.id) : ''; }
// USE: which boards he opened and which photos he has seen, by day and never by the minute. It steers what comes first.
// Every browser keeps its own line in data/use.json, so two of them never overwrite each other and all of them count.
var USE = [], SEEN = {}, _openedAt = {}, _seenTimer = null, _useTimer = null, _useSentAt = 0;
try { SEEN = JSON.parse(localStorage.getItem('m2_seen') || '{}'); } catch(e) {}
function dayOf(t) { return new Date(t).setHours(0, 0, 0, 0); }
function dayName(t) { return new Date(t).toLocaleDateString('en-CA'); } // 2026-12-31
function byDay(o) { var r = {}; Object.keys(o || {}).forEach(function(k) { r[k] = o[k].map(dayOf); }); return r; }
function boardUse() { try { return byDay(JSON.parse(localStorage.getItem('m2_board_use') || '{}')); } catch(e) { return {}; } }
function noteBoardOpen(id) {
  var u = boardUse(), now = Date.now();
  u[id] = (u[id] || []).filter(function(t) { return now - t < 60 * 864e5; });
  if (now - (_openedAt[id] || 0) > 6e4) u[id].push(dayOf(now)); // going back and forth is one visit
  _openedAt[id] = now; u[id] = u[id].slice(-60);
  keep('m2_board_use', JSON.stringify(u));
  syncUseSoon();
}
function noteSeen(id) {
  var d = dayOf(Date.now());
  if (SEEN[id] === d) return;
  SEEN[id] = d; clearTimeout(_seenTimer); _seenTimer = setTimeout(keepSeen, 1500);
}
function keepSeen() {
  clearTimeout(_seenTimer); _seenTimer = null;
  try { var there = JSON.parse(localStorage.getItem('m2_seen') || '{}'); for (var i in there) if (!(SEEN[i] >= there[i])) SEEN[i] = there[i]; localStorage.setItem('m2_seen', JSON.stringify(SEEN)); } catch(e) {} // another tab may have written too
  syncUseSoon();
}
function lastSeen() { // photo -> the last day any of his browsers showed it
  var l = Object.assign({}, SEEN), me = deviceId();
  USE.forEach(function(d) { if (d.id !== me) Object.keys(d.seen || {}).forEach(function(n) { var t = new Date(n + 'T00:00').getTime(); d.seen[n].forEach(function(i) { if (!(l[i] >= t)) l[i] = t; }); }); });
  return l;
}
function deviceId() {
  var id = localStorage.getItem('m2_device');
  if (!id) { id = deviceId.now = deviceId.now || Date.now().toString(36) + Math.random().toString(36).slice(2, 8); keep('m2_device', id); }
  return id;
}
function myUse() {
  var seen = {}, live = {};
  SEED_POSTS.forEach(function(p) { live[p.id] = true; });
  Object.keys(SEEN).forEach(function(i) { if (live[i]) { var d = dayName(SEEN[i]); (seen[d] = seen[d] || []).push(i); } });
  return { id: deviceId(), at: dayOf(Date.now()), opens: boardUse(), seen: seen };
}
function syncUseSoon() { clearTimeout(_useTimer); _useTimer = setTimeout(syncUse, Math.max(20000, _useSentAt + 6e5 - Date.now())); } // at most every 10 minutes
function syncUse() {
  clearTimeout(_useTimer); _useTimer = null;
  if (!loaded('use.json') || !loaded('posts.json')) return Promise.resolve();
  _useSentAt = Date.now();
  var me = myUse();
  USE = USE.filter(function(d) { return d.id !== me.id && _useSentAt - (d.at || 0) < 90 * 864e5; })
    .map(function(d) { return d.at === dayOf(d.at || 0) ? d : Object.assign({}, d, { at: dayOf(d.at || 0), opens: byDay(d.opens) }); }).concat(me); // lines from 2.8 lose their exact times once
  return save('use.json').then(function(r) { if (!r.ok) console.warn('use not synced', r.reason); });
}
function allUse() {
  var u = {}, me = deviceId();
  function add(o) { Object.keys(o || {}).forEach(function(k) { u[k] = (u[k] || []).concat(o[k]); }); }
  add(boardUse()); USE.forEach(function(d) { if (d.id !== me) add(d.opens); });
  Object.keys(u).forEach(function(k) { u[k].sort(function(a, b) { return a - b; }); });
  return u;
}
function liveBoards() { return getBoards().filter(function(b) { return !b.archived; }); }
function archivedBoards() { return getBoards().filter(function(b) { return b.archived; }).sort(function(a, b) { return b.archived - a.archived; }); }
// Archiving a board can also hold back its photos. Boards, groups and pins keep their lists, so bringing it back restores everything.
function holdPhotos(id, ids) {
  SEED_POSTS.forEach(function(p) { if (ids.indexOf(p.id) >= 0 && (p.archived || []).indexOf(id) < 0) p.archived = (p.archived || []).concat(id); });
}
function freePhotos(id) {
  var out = [];
  SEED_POSTS.forEach(function(p) {
    if ((p.archived || []).indexOf(id) < 0) return;
    out.push(p.id); p.archived = p.archived.filter(function(x) { return x !== id; });
    if (!p.archived.length) delete p.archived;
  });
  return out;
}
function sortedBoards() {
  var u = allUse(), now = Date.now();
  function fade(t, days) { return t ? Math.exp(-(now - t) / (days * 864e5)) : 0; }
  return liveBoards().map(function(b, i) {
    var opens = u[b.id] || [], s = 2.5 * fade(b.lastAddedAt, 5) + 1.5 * fade(opens[opens.length - 1], 3);
    opens.forEach(function(t) { s += fade(t, 14); });
    return { b: b, s: s, i: i };
  }).sort(function(x, y) { return (y.b.pinned || 0) - (x.b.pinned || 0) || y.s - x.s || x.i - y.i; }).map(function(x) { return x.b; });
}
// MERGING. The first one's photos, groups, pins and what it learned go into the second, then the first goes away.
function addIds(to, from) { return (to || []).concat((from || []).filter(function(i) { return (to || []).indexOf(i) < 0; })); }
function mergeGroupInto(b, from, to) { // groups with the same name inside both become one
  var a = groupOf(b, from), c = groupOf(b, to);
  if (!a || !c || a === c) return;
  c.ids = addIds(c.ids, a.ids);
  ['pins', 'passed'].forEach(function(k) { if (a[k] || c[k]) c[k] = addIds(c[k], a[k]); });
  if (c.passed) c.passed = c.passed.filter(function(i) { return c.ids.indexOf(i) < 0; });
  if (!c.cover && a.cover) c.cover = a.cover;
  subGroups(b, from).forEach(function(k) { k.parent = to; });
  b.groups = b.groups.filter(function(g) { return g.id !== from; });
  joinTwins(b, to);
}
function joinTwins(b, parent) {
  var seen = {};
  subGroups(b, parent).forEach(function(g) { var k = g.name.trim().toLowerCase(); if (seen[k]) mergeGroupInto(b, g.id, seen[k]); else seen[k] = g.id; });
}

// Words that say too little on their own to tie two photos together.
var _SUGGEST_STOP = new Set(['a','an','the','and','or','of','in','on','at','to','with','from','by','for','is','as','into','over','under','up','out','off','dark','light','bright','deep','soft','hard','long','short','small','large','big','little','high','low','flat','round','full','open','close','closed','left','right','side','back','front','top','bottom']);
function _tagWordsOf(tags) {
  var words = new Set();
  (tags || []).forEach(function(t) {
    String(t).toLowerCase().split(/[\s\-_\/]+/).forEach(function(w) {
      if (w.length > 2 && !_SUGGEST_STOP.has(w)) words.add(w);
    });
  });
  return words;
}
// Which board or group a photo belongs on: the one holding the photos most like it, by rare tags in common and by meaning.
// Photos he sent somewhere other than the suggestion (b.passed) pull the next ones away from it. _why keeps the words that decided.
var _why = {}, _feats = {}, _tf = { key: '', of: {} };
function featsOf(p) { // whole tags, and the words inside them at half weight
  var key = (p.visual_tags || []).join('|') + '#' + (p.hashtags || []).join('|'), c = _feats[p.id];
  if (c && c.key === key) return c.f;
  var f = {}, tags = (p.visual_tags || []).concat(p.hashtags || []);
  tags.forEach(function(t) { f[String(t).toLowerCase()] = 1; });
  _tagWordsOf(tags).forEach(function(w) { if (!f[w]) f[w] = 0.5; });
  _feats[p.id] = { key: key, f: f }; _tf.key = '';
  return f;
}
function tagVectors(all) { // a rare tag counts for more than a common one
  all.forEach(featsOf);
  var key = all.length + '|' + (all.length ? all[0].id + all[all.length - 1].id : '');
  if (_tf.key === key) return _tf.of;
  var df = {}, of = {};
  all.forEach(function(p) { for (var k in featsOf(p)) df[k] = (df[k] || 0) + 1; });
  all.forEach(function(p) {
    var f = featsOf(p), v = {}, n = 0, k;
    for (k in f) { v[k] = f[k] * Math.log(1 + all.length / df[k]); n += v[k] * v[k]; }
    n = Math.sqrt(n) || 1; for (k in v) v[k] /= n;
    of[p.id] = v;
  });
  _tf = { key: key, of: of };
  return of;
}
function suggestBoardsForPost(postId, topN, from) {
  var all = getAllPosts(), tags = tagVectors(all), mine = tags[postId], me = vecOf(postId), tied = linkMap()[postId] || {}, sim = {}, now = Date.now(), WEEK = 7 * 864e5;
  if (!mine || !Object.keys(mine).length) return [];
  function like(id) {
    if (sim[id]) return sim[id];
    var o = tags[id], t = 0, v; if (!o || id === postId) return null;
    for (var k in mine) if (o[k]) t += mine[k] * o[k];
    v = me && vecOf(id);
    return sim[id] = { id: id, t: t, s: t + (v && v.length === me.length ? 0.7 * dot(me, v) : 0) + 0.3 * (tied[id] || 0) };
  }
  function nearest(ids, n) { return (ids || []).map(like).filter(Boolean).sort(function(a, b) { return b.s - a.s; }).slice(0, n); }
  function mean(l, n) { return l.reduce(function(t, x) { return t + x.s; }, 0) / (l.length < n ? l.length + 1 : n); }
  return (from || liveBoards()).map(function(b) {
    var l = nearest(b.postIds, 5), off = nearest((b.passed || []).filter(function(id) { return (b.postIds || []).indexOf(id) < 0; }), 3), why = {}, s;
    if (!l.length || (!me && l[0].t < 0.08) || (b.passed || []).indexOf(postId) >= 0) return { board: b, score: 0 };
    s = mean(l, 5) - 0.12 * Math.min(1, off.length / 3) * (off.length ? mean(off, 3) : 0); // a nudge, not a ban
    if (b.lastAddedAt && now - b.lastAddedAt < WEEK) s *= 1 + 0.02 * (1 - (now - b.lastAddedAt) / WEEK); // only settles a near tie
    l.forEach(function(x) { for (var k in mine) if (tags[x.id][k]) why[k] = (why[k] || 0) + mine[k] * tags[x.id][k]; });
    _why[b.id] = Object.keys(why).sort(function(x, y) { return why[y] - why[x]; }).slice(0, 3);
    return { board: b, score: s };
  }).filter(function(x) { return x.score > 0; }).sort(function(a, b) { return b.score - a.score; }).slice(0, topN || 3).map(function(x) { return x.board; });
}
// He was offered one place and chose another: remembered on the board or group that was offered.
function notePass(offer, post, chosen) {
  if (!offer || !post || !chosen.length || chosen.indexOf(offer.id) >= 0) return '';
  offer.passed = (offer.passed || []).filter(function(i) { return i !== post.id; }).concat(post.id).slice(-150);
  return offer.id;
}
function unpass(u) {
  if (!u.passed) return false;
  var l = getBoards(); getBoards().forEach(function(b) { l = l.concat(b.groups || []); });
  var x = l.find(function(y) { return y.id === u.passed; });
  if (x && x.passed) x.passed = x.passed.filter(function(i) { return i !== u.id; });
  return !!x;
}
// TAGGING. One photo goes to Gemini, which answers with its tags, a sentence and the words around it.
var lastGeminiError = null;
async function scrapePostInfo(file, b64) {
  var geminiKey = getGeminiKey();
  if (!geminiKey) return null;
  lastGeminiError = null;
  var known = topTags(150);
  var prompt = `You are cataloguing one image for a private visual archive. It may be a camera photo, an artwork, a web image or a screenshot. Never assume it came from social media.

Return ONLY a raw JSON object:
{"username": null, "caption": null, "date": null, "hashtags": [], "visual_tags": [], "purpose": "", "description": "", "image_text": "", "linked": []}

- username, caption, date, hashtags: fill these ONLY if a social media post's interface is visible in the image. Otherwise null or [].
- visual_tags: 8 to 14 specific lowercase tags for what is visible: subject, clothing, objects, setting, dominant colors, mood, medium, composition. Use singular nouns and no near-duplicates.
- purpose: exactly one of "Inspiration" (art, fashion, design or visual reference), "Life" (personal everyday photo), "My Work" (only if clearly the owner's own work in progress), "Reference" (information to remember: flyer, receipt, menu, text).
- If the image is mainly a pattern or fabric, the first tag is its exact kind (tartan, gingham, houndstooth, argyle, woodland camo, tiger stripe camo, leopard print), before general words like pattern, textile or stripe.
- description: one plain sentence describing the image.
- linked: 8 to 12 single lowercase words one association away from what is shown, not repeats of the tags (red suggests fire, blood, rose).
- image_text: readable words in the image, up to 300 characters, excluding app interface text. Empty string if none.
` + (known.length ? 'Reuse these existing tags whenever they fit before inventing new ones: ' + known.join(', ') : '');

  var ctl = new AbortController(), timer = setTimeout(function() { ctl.abort(); }, 30000);
  try {
    var res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=' + geminiKey, {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [
          { text: prompt },
          { inline_data: { mime_type: file.type || 'image/jpeg', data: b64 } }
        ]}],
        generationConfig: { temperature: 0.2, maxOutputTokens: 4096, responseMimeType: 'application/json' }
      })
    });
    var data = await res.json();
    if (!res.ok) {
      lastGeminiError = 'Gemini API error (HTTP ' + res.status + '): ' + (data.error && data.error.message ? data.error.message : 'unknown error');
      console.error(lastGeminiError);
      return null;
    }
    var txt = (data.candidates?.[0]?.content?.parts?.[0]?.text) || '';
    // Strip markdown code fences if present
    txt = txt.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/,'').trim();
    var m = txt.match(/\{[\s\S]*\}/);
    if (m) {
      var parsed = JSON.parse(m[0]);
      // Clean username
      ['username', 'caption', 'date'].forEach(function(k) { if (parsed[k] === 'null' || typeof parsed[k] !== 'string') parsed[k] = null; });
      if (parsed.username) parsed.username = parsed.username.replace(/^@/, '');
      parsed.visual_tags = normTags(parsed.visual_tags);
      if (['Inspiration', 'Life', 'My Work', 'Reference'].indexOf(parsed.purpose) < 0) parsed.purpose = '';
      return parsed;
    }
    lastGeminiError = 'Gemini returned no parseable JSON (response may have been blocked or empty)';
  } catch(e) {
    lastGeminiError = 'Gemini request failed: ' + (e.name === 'AbortError' ? 'timed out' : e.message);
    console.warn('Gemini scrape error', e);
  } finally { clearTimeout(timer); }
  return null;
}

function fileToB64(file) {
  return new Promise(function(res, rej) {
    var r = new FileReader();
    r.onload = function() { res(r.result.split(',')[1]); };
    r.onerror = rej;
    r.readAsDataURL(file);
  });
}

var pendingMeta = []; // per-file hash, date taken, source
// One save at a time, so a manual upload and the share inbox never race for the same id.
var _saveChain = Promise.resolve();
function saveBatch(batch, infos, metas, opt, say) {
  var run = _saveChain.then(function() { return _saveBatch(batch, infos, metas, opt, say); });
  _saveChain = run.catch(function() {});
  return run;
}
async function _saveBatch(batch, infos, metas, opt, say) {
  var token = getGhToken(), saved = [];
  // The next number comes after every photo any device knows of, the deleted ones too. A number is never used twice.
  say('Checking…');
  await refreshLists().catch(function(e) { console.warn('refresh failed', e); });
  var idCursor = topId(SEED_POSTS.concat(TRASH.map(postOf))) + 1;
  var errors = 0;
  var errorDetails = [];
  var newPosts = [];
  for (var i = 0; i < batch.length; i++) {
    say('Saving ' + (i + 1) + ' of ' + batch.length + '…');
    var info = infos[i] || {}, fm = metas[i] || {};
    var ext = 'jpg', f, b64;
    try { f = await cleanImage(batch[i]); b64 = await fileToB64(f); }
    catch(e) { errors++; errorDetails.push('photo ' + (i + 1) + ': ' + e.message); continue; }
    var username = (opt.user || info.username || 'unknown').replace(/^@/, '');

    // Try the current cursor id; if it turns out to be taken (a genuine race
    // with another device/session uploading concurrently), advance and retry
    // with the next id — unlike recrop, an upload must NEVER silently
    // overwrite existing content, so collisions here always mean "try a
    // different id," never "retry the same write."
    var pushed = false;
    var attempts = 0;
    var recordedError = false;
    while (!pushed && attempts < 30) {
      attempts++;
      var id = String(idCursor).padStart(3, '0');
      try {
        var existsRes = await fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/contents/images/' + id + '.' + ext, {
          headers: { 'Authorization': 'token ' + token, 'Accept': 'application/vnd.github.v3+json' },
          cache: 'no-store'
        });
        if (existsRes.ok) {
          idCursor++; // taken — try the next id
          continue;
        }
        var ghRes = await fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/contents/images/' + id + '.' + ext, {
          method: 'PUT',
          headers: { 'Authorization': 'token ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: 'Add image ' + id, content: b64 })
        });
        if (ghRes.ok) {
          pushed = true;
          idCursor++;
        } else if (ghRes.status === 409 || ghRes.status === 422) {
          // Someone else grabbed this exact id in the moment between our
          // check and our write — try the next one, don't overwrite.
          idCursor++;
        } else {
          var errBody = await ghRes.json().catch(function(){ return {}; });
          throw new Error('HTTP ' + ghRes.status + ': ' + (errBody.message || 'unknown error'));
        }
      } catch(e) {
        console.error('upload push failed for id', id, e);
        errors++;
        errorDetails.push(id + ': ' + e.message);
        recordedError = true;
        break;
      }
    }
    if (!pushed) {
      if (!recordedError) {
        errors++;
        errorDetails.push('Could not find a free ID after ' + attempts + ' attempts');
      }
      continue;
    }
    var original = '';
    if (fm.cropFrom) try {
      await putRepoFile('originals/' + id + '.jpg', await fileToB64(await cleanImage(fm.cropFrom.file)), 'Keep original ' + id, true);
      original = 'https://raw.githubusercontent.com/' + GH_USER + '/' + GH_REPO + '/main/originals/' + id + '.jpg';
    } catch(e) { console.warn('original not kept for', id, e); }
    LOCAL_IMG[id] = URL.createObjectURL(f);
    var extra = await photoExtras(f), thumb = await putThumb(id, extra.thumb);
    saved.push(i);
    newPosts.push(Object.assign(original ? { original: original, crop: fm.cropFrom.rect } : {}, fm.name ? { file_name: fm.name } : {}, {
      id: id, username: username, caption: info.caption || '', hashtags: info.hashtags || [],
      post_date: info.date || '', post_key: username + '_' + id,
      visual_tags: normTags((opt.tags || []).concat(info.visual_tags || [])),
      purpose: info.purpose || '', purpose_confirmed: false,
      description: info.description || '', image_text: info.image_text || '', linked: normTags(info.linked), colors: extra.colors, pal: extra.pal, ratio: extra.ratio, thumb: thumb,
      added_at: new Date().toISOString(), taken_at: fm.taken_at || '', source: fm.source || 'file',
      set_members: [], notes: opt.note || '', fingerprint: fm.hash || '',
      image: 'https://raw.githubusercontent.com/' + GH_USER + '/' + GH_REPO + '/main/images/' + id + '.' + ext
    }, info.description || (info.visual_tags || []).length ? {} : { needs_tags: true })); // the import job tags those once a day
  }

  SEED_POSTS = SEED_POSTS.concat(newPosts);
  renderGrid();
  var sync = { ok: true };
  if (newPosts.length) { say('Saving details…'); sync = await syncPostsToGitHub(); }
  return { saved: saved, errors: errors, details: errorDetails, ok: sync.ok, reason: sync.reason };
}

// LARGE SETS: more than BIG photos, or any zip. They are cleaned here, packed into a few files and
// left in inbox/, where the import job files and tags them. Once sent, Moody can be closed.
var BIG = 12, PACK_BYTES = 12e6, PACK_COUNT = 100, bigSet = null;
function isZip(f) { return /\.zip$/i.test(f.name || '') || /zip/.test(f.type || ''); }
function isPhoto(n) { return /\.(jpe?g|png|webp|gif|heic|heif|avif|bmp|tiff?)$/i.test(n) && !/(^|\/)(__MACOSX\/|\.)/.test(n); }
// Lists a zip without unpacking it. Each photo is unpacked only when its turn comes.
async function readZip(file) {
  var tail = Math.min(file.size, 65557), end = new DataView(await file.slice(file.size - tail).arrayBuffer()), at = -1;
  for (var i = tail - 22; i >= 0; i--) if (end.getUint32(i, true) === 0x06054b50) { at = i; break; }
  if (at < 0) throw new Error(file.name + ' is not a zip Moody can read');
  var count = end.getUint16(at + 10, true), size = end.getUint32(at + 12, true), off = end.getUint32(at + 16, true);
  if (off === 0xFFFFFFFF || count === 0xFFFF) throw new Error(file.name + ' is too large. Split it into smaller zips');
  var d = new DataView(await file.slice(off, off + size).arrayBuffer()), out = [], q = 0;
  for (var n = 0; n < count && q + 46 <= d.byteLength && d.getUint32(q, true) === 0x02014b50; n++) {
    var nl = d.getUint16(q + 28, true), e = { locked: d.getUint16(q + 8, true) & 1, how: d.getUint16(q + 10, true), size: d.getUint32(q + 20, true), at: d.getUint32(q + 42, true), name: new TextDecoder().decode(new Uint8Array(d.buffer, q + 46, nl)) };
    q += 46 + nl + d.getUint16(q + 30, true) + d.getUint16(q + 32, true);
    if (isPhoto(e.name)) out.push(e);
  }
  return out.map(function(e) {
    return { name: e.name.split('/').pop(), get: async function() {
      if (e.locked) throw new Error('the zip has a password');
      var h = new DataView(await file.slice(e.at, e.at + 30).arrayBuffer()), from = e.at + 30 + h.getUint16(26, true) + h.getUint16(28, true), part = file.slice(from, from + e.size);
      var b = e.how === 0 ? part : e.how === 8 ? await new Response(part.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob() : null;
      if (!b) throw new Error('packed in a way Moody cannot open');
      var t = e.name.split('.').pop().toLowerCase();
      return new File([b], e.name.split('/').pop(), { type: 'image/' + (t === 'jpg' ? 'jpeg' : t) });
    } };
  });
}
// The same photo again. Same file, or the same picture saved by another app: the rule is the one in
// tools/import_inbox.py (look, same_as), so change both together. The job cannot ask, so it keeps one.
var _copyJob = 0, _looks = {};
async function lookOf(blob) { // 24 by 24 averages, and the shape
  var url = URL.createObjectURL(blob), im = new Image();
  try { await new Promise(function(ok, no) { im.onload = ok; im.onerror = no; im.src = url; }); } finally { URL.revokeObjectURL(url); }
  var c = document.createElement('canvas'), x, out = [], d; c.width = c.height = 240; x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(im, 0, 0, 240, 240); d = x.getImageData(0, 0, 240, 240).data;
  for (var r = 0; r < 24; r++) for (var q = 0; q < 24; q++) for (var ch = 0; ch < 3; ch++) { var t = 0; for (var a = 0; a < 10; a++) for (var b = 0; b < 10; b++) t += d[((r * 10 + a) * 240 + q * 10 + b) * 4 + ch]; out.push(t / 100); }
  var sd = [0, 1, 2].reduce(function(s, ch) { var l = out.filter(function(_, i) { return i % 3 === ch; }), m = l.reduce(function(p, v) { return p + v; }, 0) / l.length; return s + Math.sqrt(l.reduce(function(p, v) { return p + (v - m) * (v - m); }, 0) / l.length); }, 0) / 3;
  return { px: out, ratio: im.naturalWidth / im.naturalHeight, sd: sd };
}
async function savedLook(p) {
  var key = p.id + '.' + (p.rev || ''); if (key in _looks) return _looks[key];
  var b = null, u = thumbUrl(p);
  try { var r = await fetch(u); if (r.ok) b = await r.blob(); } catch(e) {}
  try { if (!b) { var m = u.match(/moody-data\/main\/((?:images|thumbs)\/[^?#]+)/); if (m) b = await (await fetch(await directPhoto(u, m[1]))).blob(); } _looks[key] = b ? await lookOf(b) : null; } catch(e) { return null; }
  return _looks[key];
}
function lookGap(a, b) { // how far apart two pictures are, or nothing when they are not the same one
  if (!a || !b || Math.abs(b.ratio / a.ratio - 1) > 0.015) return null;
  var t = 0; for (var i = 0; i < a.px.length; i++) { var d = Math.abs(a.px[i] - b.px[i]); if (d > 64) return null; t += d; }
  t /= a.px.length; return t < Math.max(0.8, Math.min(4, 0.12 * a.sd)) ? t : null;
}
async function findCopies(files, metas, keep) {
  var posts = getAllPosts(), by = {}, out = [], job = _copyJob; posts.forEach(function(p) { if (p.fingerprint) by[p.fingerprint] = p; });
  for (var i = 0; i < files.length; i++) {
    if (!keep[i]) continue;
    var twin = by[metas[i].hash] || null;
    if (!twin) try {
      var ex = await photoExtras(files[i]), mine = await lookOf(files[i]), best = null; // only photos in the same colors are opened and compared
      var near = posts.map(function(p) { return { p: p, s: Math.min(palMatch(ex.pal, p.pal), palMatch(p.pal, ex.pal)) }; }).filter(function(x) { return x.s > 0.75; }).sort(function(a, b) { return b.s - a.s; }).slice(0, 30);
      var got = await Promise.all(near.map(function(x) { return savedLook(x.p); }));
      got.forEach(function(l, k) { var g = lookGap(mine, l); if (g !== null && (!best || g < best.g)) best = { g: g, p: near[k].p }; });
      twin = best && best.p;
    } catch(e) { console.warn('could not compare', e); }
    if (job !== _copyJob) return [];
    if (twin) out.push({ i: i, file: files[i], p: twin });
  }
  return out;
}

function deleteCrop(id) {
  try {
    var c = getCrops();
    if (c[id] !== undefined) { delete c[id]; localStorage.setItem('m2_crops', JSON.stringify(c)); }
  } catch(e) {}
}

// RECROP from lightbox. Always starts from the original, with the current crop as the frame.
async function readRepoFile(path, ref) {
  var r = await fetch(ghUrl(path) + (ref ? '?ref=' + ref : ''), { headers: ghHeaders(), cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  var meta = await r.json(), b64 = meta.content;
  if (!b64 || !b64.trim()) { // over 1 MB: GitHub leaves the content out
    r = await fetch(REPO_API + '/git/blobs/' + meta.sha, { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) throw new Error('blob HTTP ' + r.status);
    b64 = (await r.json()).content;
  }
  return b64.replace(/\n/g, '');
}
// Photos recropped before originals were kept: the uncropped file is still in the storage history.
async function firstVersion(path) {
  try {
    var r = await fetch(REPO_API + '/commits?path=' + encodeURIComponent(path) + '&per_page=100', { headers: ghHeaders(), cache: 'no-store' }), l = r.ok ? await r.json() : [];
    return l.length > 1 ? await readRepoFile(path, l[l.length - 1].sha) : null;
  } catch(e) { console.warn('first version not found', path, e); return null; }
}
// keepExisting: leave a file that is already there alone.
async function putRepoFile(path, b64, message, keepExisting) {
  for (var i = 0; ; i++) {
    var body = { message: message, content: b64 }, r;
    if (await timed(60000, async function(signal) {
      var cur = await fetch(ghUrl(path), { headers: ghHeaders(), cache: 'no-store', signal: signal });
      if (cur.ok) body.sha = (await cur.json()).sha; else if (cur.status !== 404) throw refused(cur);
      return cur.ok;
    }) && keepExisting) return;
    r = await timed(180000, function(signal) { return fetch(ghUrl(path), { method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()), body: JSON.stringify(body), signal: signal }); });
    if (r.ok) return;
    if ((r.status !== 409 && r.status !== 422) || i >= 3) throw new Error('GitHub rejected the save (HTTP ' + r.status + ')');
    await lbDelay(ghBackoff(i));
  }
}
function boardPosts(b) { var ids = {}; (b.postIds || []).forEach(function(i) { ids[i] = true; }); return getAllPosts().filter(function(p) { return ids[p.id]; }); }
function unsortedCount() {
  var on = {}; getBoards().forEach(function(b) { (b.postIds || []).forEach(function(i) { on[i] = true; }); });
  return getAllPosts().filter(function(p) { return !on[p.id]; }).length;
}
// On a board, every group on it. In a group, only the groups inside it, however deep.
function insideOf(b, gid) { return (b.groups || []).filter(function(g) { return g.id !== gid && groupPath(b, g.id).some(function(x) { return x.id === gid; }); }); }
function groupAll(b, gid) { var s = {}, g = groupOf(b, gid); (g ? [g] : []).concat(insideOf(b, gid)).forEach(function(x) { x.ids.forEach(function(i) { s[i] = true; }); }); return Object.keys(s); }
function bestGroup(post) {
  var b = scopeBoard(), l = b ? scopeGroups(b).filter(function(g) { return g.ids.indexOf(post.id) < 0; }) : [];
  return suggestBoardsForPost(post.id, 1, l.map(function(g) { return { id: g.id, postIds: groupAll(b, g.id), passed: g.passed }; })).map(function(x) { return groupOf(b, x.id); });
}
function bestBoard(post) {
  var l = liveBoards().filter(function(b) { return (b.postIds || []).indexOf(post.id) < 0; });
  var out = suggestBoardsForPost(post.id, 1, l); upOffer = out[0] || null;
  l.slice().sort(function(a, b) { return (b.lastAddedAt || 0) - (a.lastAddedAt || 0); }).forEach(function(b) { if (!out.length) out.push(b); });
  return out;
}
function boardsByName() { return liveBoards().sort(function(a, b) { return (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || a.name.localeCompare(b.name); }); }
function palMatch(a, b) {
  var t = 0;
  (a || []).forEach(function(x) {
    var l = _palLab[x[0]] || (_palLab[x[0]] = hexLab(x[0])), best = 0;
    (b || []).forEach(function(y) { var m = _palLab[y[0]] || (_palLab[y[0]] = hexLab(y[0])), d = (l[0] - m[0]) * (l[0] - m[0]) * 0.5 + (l[1] - m[1]) * (l[1] - m[1]) + (l[2] - m[2]) * (l[2] - m[2]); best = Math.max(best, Math.exp(-d / 0.008) * Math.min(1, y[1] / Math.max(5, x[1] * 0.6))); });
    t += Math.min(x[1], 60) * best;
  });
  return t / ((a || []).reduce(function(s, x) { return s + Math.min(x[1], 60); }, 0) || 1);
}
// RELATED means close in meaning first and sharing words second, where a rare word says more than a common one. Photos he tied
// together himself come before anything Moody finds. Color plays no part.
var WORDS = 0.3, NEAR_ANY = 0.6; // NEAR_ANY: how close any two photos are in meaning, for one that has no meaning saved yet
function relate(id, pool) {
  var tags = tagVectors(getAllPosts()), mine = tags[id] || {}, v = vecOf(id), tied = linkMap()[id] || {};
  return pool.filter(function(p) { return p.id !== id; }).map(function(p) {
    var o = tags[p.id] || {}, w = vecOf(p.id), t = tied[p.id] || 0, s = 0, k;
    for (k in mine) if (o[k]) s += mine[k] * o[k];
    return { p: p, s: (v && w && v.length === w.length ? dot(v, w) : NEAR_ANY) + WORDS * s + (t > 0 ? 1 + t : 0.45 * t) };
  }).sort(function(a, b) { return b.s - a.s; });
}
function likeRank(id, pool) { return postById(id) ? relate(id, pool).slice(0, 90).map(function(x) { return x.p; }) : []; }

// WHAT COMES FIRST. Both tabs start with three kinds of photo, each marked by a letter:
//   F  just saved: the last wave first, and in it what he has not come back to yet
//   N  related to the photo before it, but kept on another board
//   O  unseen the longest. Once seen, a photo goes to the back of that line. p.rest keeps one out of it
// No board fills more than a third, and no group more than a few places, so one big wave never takes over.
var ALL_FIRST = 'FNOFFNOFNFOFNOFNOFNO';
function boardsOf() { // photo -> the boards it is on
  var on = {};
  liveBoards().forEach(function(b) { (b.postIds || []).forEach(function(i) { (on[i] = on[i] || []).push(b.id); }); });
  return on;
}
function room(places, on, of) { // answers whether a photo still fits, and takes its place
  var most = Math.floor(places / 3), few = Math.max(2, Math.ceil(places / 6)), full = {}, used = {};
  return {
    used: used,
    fits: function(p) { return !used[p.id] && !(on[p.id] || []).some(function(b) { return (full[b] || 0) >= most; }) && !(on[p.id] && of[p.id] && on[p.id].indexOf(of[p.id]) < 0 && (full[of[p.id]] || 0) >= few); },
    take: function(p) { used[p.id] = true; (on[p.id] || []).concat(on[p.id] && on[p.id].indexOf(of[p.id]) < 0 ? of[p.id] : []).forEach(function(k) { full[k] = (full[k] || 0) + 1; }); return p; }
  };
}
function savedAt(p) { return Date.parse(p.added_at || 0) || 0; }
function newest(posts, seen) {
  var wave = 0, last = null;
  return posts.slice().sort(function(a, b) { return savedAt(b) - savedAt(a); }).map(function(p) {
    var t = savedAt(p);
    if (last !== null && last - t > 6 * 36e5) wave++;
    last = t;
    return { p: p, k: 2 * wave + (seen[p.id] > dayOf(t) ? 1.5 : 0) + Math.random() };
  }).sort(function(a, b) { return a.k - b.k; }).map(function(x) { return x.p; });
}
function unseenLongest(posts, seen) {
  var week = dayOf(Date.now()) - 6 * 864e5;
  return posts.map(function(p) { return { p: p, t: Math.max(seen[p.id] || 0, dayOf(savedAt(p))), k: Math.random() }; })
    .filter(function(x) { return !x.p.rest && x.t < week; }).sort(function(a, b) { return a.t - b.t || a.k - b.k; }).map(function(x) { return x.p; });
}
function allMix(posts) {
  var of = kindOf(), on = boardsOf(), seen = lastSeen(), left = room(ALL_FIRST.length, on, of), fresh = newest(posts, seen), old = unseenLongest(posts, seen), out = [], before = null, line = {}, isNew = {}, any = null;
  fresh.slice(0, 24).forEach(function(p) { isNew[p.id] = true; });
  function first(l, ok) { return l.find(function(p) { return left.fits(p) && (!ok || ok(p)); }); }
  function related() {
    var home = on[before.id] || [], l = [];
    relate(before.id, posts).some(function(x) { if (left.fits(x.p) && !isNew[x.p.id] && on[x.p.id] && !on[x.p.id].some(function(b) { return home.indexOf(b) >= 0; })) l.push(x.p); return l.length === 5; });
    return l[Math.floor(Math.pow(Math.random(), 2) * l.length)]; // one of the five closest, mostly the closest
  }
  if (posts.length > ALL_FIRST.length) ALL_FIRST.split('').forEach(function(kind) {
    var p = kind === 'N' ? before && related() : kind === 'O' ? first(old, function(q) { return !isNew[q.id] && !(line[of[q.id]] >= 2); }) : first(fresh);
    p = p || first(any = any || spread(posts, of)); // none of that kind left: by chance, with the same room for each board
    if (!p) return;
    if (kind === 'O') line[of[p.id]] = (line[of[p.id]] || 0) + 1;
    if (kind === 'F') before = p;
    out.push(left.take(p));
  });
  return out.concat(spread(posts.filter(function(p) { return !left.used[p.id]; }), of));
}
// LATELY. 24 photos: 8 from the last wave, and between them 16 that fit what he has been looking at. With a color it shows more.
var LATELY = 24;
function latelyPosts(pool, wide) {
  var fit = latelyScores(pool).map(function(x) { return x.p; });
  if (wide) return fit.slice(0, Math.max(LATELY, Math.min(240, Math.round(pool.length * 0.4))));
  var of = kindOf(), left = room(LATELY, boardsOf(), of), fresh = newest(pool, lastSeen()), out = [];
  for (var i = 0; i < LATELY; i++) { var l = i % 3 ? fit : fresh, p = l.find(left.fits); if (p) out.push(left.take(p)); }
  return out;
}

// ── DUPLICATE FINDER ─────────────────────────────────────────────────────────
// Perceptual (difference) hash of every image, computed in-browser on a 9x8
// canvas, cached per-id in localStorage so re-scans only hash new photos.
// Pairs within a small hamming distance are shown for review; merging keeps
// one post, unions the tags and board memberships of both, and sends the
// other copy to Recently Deleted (so a wrong merge is recoverable for 7 days).
function _dhashFromImg(img) {
  var c = document.createElement('canvas');
  c.width = 9; c.height = 8;
  var ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0, 9, 8);
  var d = ctx.getImageData(0, 0, 9, 8).data;
  function luma(x, y) { var i = (y * 9 + x) * 4; return d[i] * 0.299 + d[i+1] * 0.587 + d[i+2] * 0.114; }
  var bits = '';
  for (var y = 0; y < 8; y++) for (var x = 0; x < 8; x++) bits += luma(x, y) > luma(x + 1, y) ? '1' : '0';
  return bits;
}
function _hamming(a, b) {
  var n = 0;
  for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
  return n;
}
function _getHashCache() { try { return JSON.parse(localStorage.getItem('m2_img_hashes') || '{}'); } catch(e) { return {}; } }
function _getDupeIgnores() { try { return JSON.parse(localStorage.getItem('m2_dupe_ignore') || '{}'); } catch(e) { return {}; } }
