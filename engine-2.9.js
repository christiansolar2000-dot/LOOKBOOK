// Moody: the engine. It loads, saves, syncs, imports, tags, searches and works out what relates to what.
// It holds no screens. index.html draws those and calls this. It loads first, so nothing here may call a screen while loading.
const GH_USER = 'christiansolar2000-dot';
const GH_REPO = 'moody-data'; // private. The app code stays in the public repo.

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
// Free the old collection's caches on this device. The originals live on the archive branch.
try { localStorage.removeItem('lb_posts_cache'); localStorage.removeItem('lb_img_hashes'); } catch(e) {}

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
async function forgetDevice() {
  try { await caches.delete('moody-key'); await caches.delete('moody-img'); } catch(e) {}
  ['posts', 'boards', 'trash', 'canvas', 'notes', 'pairs', 'use', 'old_review'].forEach(function(k) { localStorage.removeItem('m2_' + k + '_cache'); });
  location.reload();
}
async function prepareStore() {
  if (!getGhToken()) {
    STORE_MSG = new URLSearchParams(location.search).has('board') ? 'This board is private.' : 'Add your storage key in Settings to open your photos.';
    return false;
  }
  // The image worker is a speed-up, never a gate: some iPhone browsers leave it waiting forever.
  await Promise.race([
    shareKeyWithWorker().catch(function(e) { console.warn('image worker', e); }),
    new Promise(function(r) { setTimeout(r, 4000); })
  ]);
  try {
    var ctl = new AbortController(), timer = setTimeout(function() { ctl.abort(); }, 15000), r;
    try { r = await fetch(REPO_API, { headers: ghHeaders(), cache: 'no-store', signal: ctl.signal }); } finally { clearTimeout(timer); }
    if (r.status === 401) { STORE_MSG = 'GitHub no longer accepts this key. Add a new one in Settings.'; return false; }
    if (r.status === 404 || r.status === 403) { STORE_MSG = 'This key cannot open ' + GH_REPO + '. Give it access on GitHub, or add a new key in Settings.'; return false; }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    if ((await r.json()).private !== true) { STORE_MSG = GH_REPO + ' is public, so saving is off. Make it private on GitHub, then reload.'; return false; }
    // First run: create the empty data files. Existing files are never touched.
    var l = await fetch(ghUrl('data'), { headers: ghHeaders(), cache: 'no-store' }), have = {};
    if (l.ok) (await l.json()).forEach(function(f) { have[f.name] = true; });
    else if (l.status !== 404) throw new Error('HTTP ' + l.status);
    var want = { 'posts.json': '[]', 'boards.json': '[]', 'trash.json': '[]', 'notes.json': '[]', 'pairs.json': '[]', 'use.json': '[]', 'vectors.json': '[]', 'canvas.json': '{}' };
    for (var name in want) {
      if (have[name]) continue;
      var p = await fetch(ghUrl('data/' + name), { method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()), body: JSON.stringify({ message: 'Create ' + name, content: btoa(want[name]) }) });
      if (p.status === 403 || p.status === 404) { STORE_MSG = 'This key can read ' + GH_REPO + ' but not save to it. Its Contents permission must be Read and write.'; return false; }
      if (!p.ok && p.status !== 409 && p.status !== 422) throw new Error('HTTP ' + p.status);
    }
    STORE_OK = true; STORE_MSG = '';
    return true;
  } catch(e) {
    STORE_MSG = 'Could not reach GitHub. Showing what is saved on this device. Reload to try again.';
    console.warn('store check failed', e);
    return false;
  }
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

// SHARE INBOX: the iPhone Shortcut drops images in inbox/ and a job in the moody-data repo
// tags and files them (tools/import_inbox.py there), so Moody never has to stay open.
// Here we only say what is on its way and pick up new photos while the app is on screen.
var _inboxBusy = false, _inboxAt = 0, _inboxTimer = null, _inboxSince = 0;
// Merges photos saved elsewhere into this session. Unsaved edits made here stay.
function pullPosts() {
  return ghSerialize(async function() {
    var r = await fetch(ghUrl('data/posts.json'), { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var meta = await r.json(), base = GH_BASE['posts.json'];
    if (!base || meta.sha === base.sha) return 0;
    var txt = meta.content && meta.content.trim() ? meta.content : null;
    if (!txt) {
      var b = await fetch(REPO_API + '/git/blobs/' + meta.sha, { headers: ghHeaders(), cache: 'no-store' });
      if (!b.ok) throw new Error('blob HTTP ' + b.status);
      txt = (await b.json()).content;
    }
    var remote = JSON.parse(ghDecode(txt)), had = {};
    if (!Array.isArray(remote)) throw new Error('posts.json is not a list');
    SEED_POSTS.forEach(function(p) { had[p.id] = true; });
    SEED_POSTS = ghMerge3(base.map, SEED_POSTS, remote, _postKey, mergePost);
    ghSetBase('posts.json', meta.sha, remote, _postKey);
    try { localStorage.setItem('m2_posts_cache', JSON.stringify(SEED_POSTS)); } catch(e) {}
    buildPills(); renderGrid(); scheduleVectors();
    return SEED_POSTS.filter(function(p) { return !had[p.id]; }).length;
  });
}
async function checkInbox() {
  clearTimeout(_inboxTimer);
  if (!STORE_OK || _inboxBusy || VIEW_ONLY || !GH_BASE['posts.json']) return;
  _inboxBusy = true; _inboxAt = Date.now();
  try {
    var l = await fetch(ghUrl('inbox'), { headers: ghHeaders(), cache: 'no-store' });
    var files = l.ok ? (await l.json()).filter(function(f) { return f.type === 'file'; }).map(function(f) { return f.name; }) : [];
    var n = files.reduce(function(t, f) { var z = f.match(/^batch-.*-(\d+)\.zip$/i); return t + (z ? +z[1] : /\.(jpe?g|png|webp|zip)$/i.test(f) ? 1 : 0); }, 0);
    var added = await pullPosts(), web = l.ok || l.status === 404 ? webDone(files) : '', old = oldWaiting() + Object.keys(webWaiting()).length;
    dropUndone();
    if (web) toast(web + (added ? ' Find them in Sort or on their board.' : ''), 8000);
    else if (added) toast(added + ' new ' + (added === 1 ? 'photo' : 'photos') + ' added. Find ' + (added === 1 ? 'it' : 'them') + ' in Sort.', 7000);
    else if (n && !_inboxSince) toast(n + ' shared ' + (n === 1 ? 'photo is' : 'photos are') + ' being added. You can close Moody.', 7000);
    var untagged = SEED_POSTS.filter(function(p) { return p.needs_tags; }).length;
    _inboxSince = n || old || untagged ? _inboxSince || Date.now() : 0;
    // Look again while some are waiting, for up to 15 minutes.
    if ((n || old || untagged) && Date.now() - _inboxSince < 9e5) _inboxTimer = setTimeout(function() { if (document.visibilityState === 'visible') checkInbox(); }, 30000);
  } catch(e) { console.warn('inbox check failed', e); }
  finally { _inboxBusy = false; }
}
document.addEventListener('visibilitychange', function() {
  if (document.visibilityState === 'visible' && Date.now() - _inboxAt > 20000) checkInbox();
});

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
    var cur = await fetch(ghUrl(path), { headers: ghHeaders(), cache: 'no-store' });
    if (cur.ok) body.sha = (await cur.json()).sha;
    var r = await fetch(ghUrl(path), { method: 'PUT', headers: { 'Authorization': 'token ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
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
var VECS = [], vecsReady = false, _vecTimer = null, _vecCache = {}, _queryCache = {};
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
async function loadVectors() {
  try {
    var r = await fetch(ghUrl('data/vectors.json'), { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var meta = await r.json(), txt = meta.content && meta.content.trim() ? meta.content : null;
    if (!txt) {
      var b = await fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/git/blobs/' + meta.sha, { headers: ghHeaders(), cache: 'no-store' });
      if (!b.ok) throw new Error('blob HTTP ' + b.status);
      txt = (await b.json()).content;
    }
    VECS = JSON.parse(ghDecode(txt)); indexVecs();
    ghSetBase('vectors.json', meta.sha, VECS, _postKey);
    vecsReady = true; scheduleVectors();
  } catch(e) { console.warn('meaning index not loaded', e); }
}
function scheduleVectors() { clearTimeout(_vecTimer); _vecTimer = setTimeout(updateVectors, 2500); }
var _vecBusy = false;
async function updateVectors() {
  if (!vecsReady || !postsReady || !GH_BASE['posts.json'] || VIEW_ONLY || !getGhToken() || !getGeminiKey()) return;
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
    var r = await ghSerialize(function() { return ghSafeWriteArray('vectors.json', function() { return VECS; }, function(v) { VECS = v; indexVecs(); }, _postKey); });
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

// LATELY: suggestions from recent activity on this device. A lens you open, never a reorder of All.
var LATELY_MIN = 8;
function latelyOn() { return localStorage.getItem('m2_lately_off') !== '1'; }
function getSearches() { try { return JSON.parse(localStorage.getItem('m2_searches') || '[]'); } catch(e) { return []; } }
function rememberSearch(t) {
  var s = getSearches().filter(function(x) { return x !== t; }).concat(t).slice(-8);
  try { localStorage.setItem('m2_searches', JSON.stringify(s)); } catch(e) {}
}
function latelyScores(pool) {
  var now = Date.now(), DAY = 864e5, log = getLog(), tagW = {}, colW = {}, seeds = {}, mix = null, opened = {};
  getAllPosts().forEach(function(p) {
    var e = log[p.id] || {}, act = Math.max(e.board || 0, e.keep || 0, e.open || 0), w = 0;
    if (e.open && now - e.open < DAY) opened[p.id] = true;
    if (act && now - act < 14 * DAY) w = (e.board ? 3 : e.keep ? 2 : 1) * (1 - (now - act) / (14 * DAY));
    var age = now - Date.parse(p.added_at || 0);
    if (age < 7 * DAY) w += 1 - age / (7 * DAY);
    var liked = likedAt(p);
    if (liked) w += 0.3 + 2 * Math.max(0, 1 - (now - liked) / (30 * DAY)); // what he likes keeps counting a little
    if (w <= 0) return;
    seeds[p.id] = w;
    (p.visual_tags || []).forEach(function(t) { tagW[t] = (tagW[t] || 0) + w; });
    (p.colors || []).forEach(function(c) { colW[c] = (colW[c] || 0) + w; });
    var v = vecOf(p.id);
    if (v) { mix = mix || v.map(function() { return 0; }); v.forEach(function(x, i) { mix[i] += x * w; }); }
  });
  var total = Object.keys(seeds).reduce(function(t, k) { return t + seeds[k]; }, 0) || 1;
  getSearches().forEach(function(s) { words(s).forEach(function(w) { tagW[w] = (tagW[w] || 0) + total * 0.2; }); });
  if (mix) mix = unitVec(mix);
  return pool.map(function(p) {
    var own = seeds[p.id] || 0, s = 0, v = vecOf(p.id); // a photo does not count as evidence for itself
    (p.visual_tags || []).forEach(function(t) { s += ((tagW[t] || 0) - own) / total; });
    (p.colors || []).forEach(function(c) { s += 0.3 * ((colW[c] || 0) - own) / total; });
    if (mix && v && v.length === mix.length) s += 2 * dot(mix, v);
    return { p: p, s: opened[p.id] ? s * 0.4 : s };
  }).sort(function(a, b) { return b.s - a.s; });
}

// TEST NOTES: one line per annoyance, saved with the page it was written on.
var NOTES = [];
function cacheNotes() { try { localStorage.setItem('m2_notes_cache', JSON.stringify(NOTES)); } catch(e) {} }
async function loadNotes() {
  try { NOTES = JSON.parse(localStorage.getItem('m2_notes_cache') || '[]'); } catch(e) { NOTES = []; }
  var token = getGhToken(), h = { 'Accept': 'application/vnd.github.v3+json' };
  if (token) h['Authorization'] = 'token ' + token;
  try {
    var r = await fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/contents/data/notes.json', { headers: h, cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var meta = await r.json(), remote = JSON.parse(ghDecode(meta.content) || '[]');
    var pending = NOTES.filter(function(n) { return n.pending && !remote.some(function(x) { return x.id === n.id; }); });
    ghSetBase('notes.json', meta.sha, remote, function(n) { return n.id; });
    NOTES = remote.concat(pending);
    cacheNotes();
    if (pending.length) syncNotes();
  } catch(e) { console.warn('notes not loaded, using this device', e); }
}
function syncNotes() {
  return ghSerialize(async function() {
    var sent = NOTES.filter(function(n) { return n.pending; });
    sent.forEach(function(n) { delete n.pending; });
    var r = await ghSafeWriteArray('notes.json', function() { return NOTES; }, function(v) { NOTES = v; }, function(n) { return n.id; });
    if (!r.ok) sent.forEach(function(n) { n.pending = true; });
    cacheNotes(); renderNotes();
    return r;
  });
}
let postsReady = false;

// posts.json is now the single source of truth for ALL post metadata (1-478+),
// replacing the old split where 1-120 lived hardcoded in this file and everything
// else lived only in this device's localStorage (which meant it was invisible on
// any other device, and silently lost if storage was ever cleared).
async function loadAllPosts() {
  // Instant paint from last-known-good local cache while the network fetch runs
  try {
    var cached = localStorage.getItem('m2_posts_cache');
    if (cached) SEED_POSTS = JSON.parse(cached);
  } catch(e) { /* ignore corrupt cache */ }

  // Use the GitHub Contents API rather than raw.githubusercontent.com — the
  // raw CDN has a real backend propagation delay for freshly-written files
  // (confirmed: still stale 60+ seconds after a successful write in testing),
  // which would make cross-device sync feel broken/unreliable. The Contents
  // API is immediately consistent. Token is optional (60 req/hr unauthenticated
  // is plenty for personal use) but used when available for a higher limit.
  try {
    var token = getGhToken();
    var headers = { 'Accept': 'application/vnd.github.v3+json' };
    if (token) headers['Authorization'] = 'token ' + token;
    // posts.json has grown past the size where the Contents API will inline it
    // (large files come back with content:"" ), so fetch in two steps: get the
    // blob SHA via the Contents API, then pull the full body from the Git blob
    // API, which always returns complete base64 regardless of file size. Both
    // endpoints are immediately consistent (unlike the raw CDN).
    var metaRes = await fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/contents/data/posts.json', { headers: headers, cache: 'no-store' });
    if (!metaRes.ok) throw new Error('contents HTTP ' + metaRes.status);
    var meta = await metaRes.json();
    var jsonStr;
    if (meta.content && meta.content.trim()) {
      // Small enough that Contents inlined it — use directly.
      jsonStr = decodeURIComponent(escape(atob(meta.content.replace(/\n/g, ''))));
    } else {
      // Empty inline content — fetch the blob by SHA.
      var blobRes = await fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/git/blobs/' + meta.sha, { headers: headers, cache: 'no-store' });
      if (!blobRes.ok) throw new Error('blob HTTP ' + blobRes.status);
      var blob = await blobRes.json();
      jsonStr = decodeURIComponent(escape(atob(blob.content.replace(/\n/g, ''))));
    }
    var data = JSON.parse(jsonStr);
    if (Array.isArray(data)) ghSetBase('posts.json', meta.sha, data, _postKey);
    if (Array.isArray(data)) {
      SEED_POSTS = data;
      // Cache write is best-effort: posts.json can exceed the ~5MB localStorage
      // quota, and a QuotaExceededError here must NOT discard the freshly fetched
      // data (that was the old "changes revert" bug — a full cache would throw and
      // leave the app on stale data). Fall back to trimming, then skip silently.
      try {
        localStorage.setItem('m2_posts_cache', JSON.stringify(SEED_POSTS));
      } catch(quotaErr) {
        try {
          localStorage.removeItem('m2_posts_cache');
          localStorage.setItem('m2_posts_cache', JSON.stringify(SEED_POSTS));
        } catch(quotaErr2) {
          // Still too big — run this session on fresh in-memory data, no cache.
          console.warn('posts cache skipped (localStorage quota); using live data in memory', quotaErr2);
        }
      }
    }
  } catch(e) {
    console.warn('Could not fetch posts.json from GitHub — using local cache (may be stale)', e);
  }
  postsReady = true;
}
function isHeld(p) { return !!(p.archived && p.archived.length); }
function getAllPosts() {
  return archiveOpen || !SEED_POSTS.some(isHeld) ? SEED_POSTS : SEED_POSTS.filter(function(p) { return !isHeld(p); });
}

// Push the full current post list back to GitHub. This is what makes edits
// (new uploads, re-tags, notes, deletes) permanent and synced across every
// device — exactly the same guarantee posts 1-120 always had, now extended
// to everything. Always verifies the write actually succeeded; never fails
// silently.
function lbDelay(ms) { return new Promise(function(res) { setTimeout(res, ms); }); }

// ── GLOBAL WRITE QUEUE ──────────────────────────────────────────────────────
// Every GitHub write (posts, boards, canvas, trash, image deletes) goes through
// this single chain so no two writers ever race each other advancing the branch.
// Concurrent writers were the source of the "is at X but expected Y" HTTP 409s:
// e.g. sortDelete used to fire posts+boards+image writes simultaneously, and the
// idle censor audit can write posts.json at any moment. Retries inside each
// writer call the _raw function directly, so a retry never re-enters the queue.
var _ghWriteChain = Promise.resolve();
function ghSerialize(fn) {
  var run = _ghWriteChain.then(function() { return fn(); });
  _ghWriteChain = run.then(function(){}, function(){}); // never let the chain break
  return run;
}
function ghBackoff(attempt) { return 400 * (attempt + 1) + Math.random() * 400; }

// ── SAFE WRITES (safety patch 2026-11) ──────────────────────────────────────
// Every JSON file remembers the version this device last loaded (GH_BASE).
// Before saving, if GitHub has a newer version (another device saved), the
// two are merged item by item instead of this device overwriting it:
// local edits and deletes win, the other device's additions and edits are kept.
// If this device never loaded the file (failed fetch), saving is refused, so a
// blank or stale device can never wipe the collection.
var GH_BASE = {}; // file -> { sha, map: {key: json} }
function escHtml(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function(c) { return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
function ghDecode(b64) { return decodeURIComponent(escape(atob(String(b64 || '').replace(/\n/g, '')))); }
function ghMapOf(arr, keyFn) { var m = {}; (arr || []).forEach(function(it) { m[String(keyFn(it))] = JSON.stringify(it); }); return m; }
function ghSetBase(file, sha, arr, keyFn) { GH_BASE[file] = { sha: sha || null, map: ghMapOf(arr, keyFn) }; }
function ghMerge3(baseMap, local, remote, keyFn, both) {
  var localMap = {}; local.forEach(function(it) { localMap[String(keyFn(it))] = it; });
  var remoteKeys = {}; var out = [];
  remote.forEach(function(r) {
    var k = String(keyFn(r)); remoteKeys[k] = true;
    if (Object.prototype.hasOwnProperty.call(localMap, k)) {
      var l = localMap[k];
      var localUnchanged = (k in baseMap) && JSON.stringify(l) === baseMap[k];
      out.push(localUnchanged ? r : both && (k in baseMap) ? both(JSON.parse(baseMap[k]), l, r) : l);
    } else if (!(k in baseMap)) {
      out.push(r); // added on another device
    } // else: deleted on this device -> drop
  });
  local.forEach(function(l) {
    var k = String(keyFn(l));
    if (remoteKeys[k]) return;
    if (!(k in baseMap)) out.push(l); // added on this device
    else if (JSON.stringify(l) !== baseMap[k]) out.push(l); // edited here, deleted elsewhere: keep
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
      var m = { id: g.id, name: l.name !== b.name ? l.name : g.name, pinned: !!l.pinned !== !!b.pinned ? !!l.pinned : !!g.pinned, parent: (l.parent || null) !== (b.parent || null) ? l.parent || null : g.parent || null, ids: ids(b.ids, l.ids, g.ids) };
      ['pins', 'passed'].forEach(function(k) { if (b[k] || l[k] || g[k]) m[k] = ids(b[k], l[k], g[k]); });
      var cv = (l.cover || '') !== (b.cover || '') ? l.cover : g.cover; if (cv) m.cover = cv;
      return m;
    });
    (local.groups || []).forEach(function(g) { if (!by(base.groups, g.id) && !by(out.groups, g.id)) out.groups.push(g); });
  }
  if (local.lastAddedAt || remote.lastAddedAt) out.lastAddedAt = Math.max(local.lastAddedAt || 0, remote.lastAddedAt || 0);
  return out;
}
async function ghSafeWriteArray(file, getLocal, setLocal, keyFn, _attempt, both) {
  _attempt = _attempt || 0;
  var token = getGhToken();
  if (!token) return { ok: false, reason: 'Connect Moody in Settings, then try again.' };
  var base = GH_BASE[file];
  if (!base) return { ok: false, reason: file + ' never loaded from GitHub on this device, so saving is blocked to protect your collection. Reload the app and try again.' };
  var api = 'https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/contents/data/' + file;
  var hdr = { 'Authorization': 'token ' + token, 'Accept': 'application/vnd.github.v3+json' };
  try {
    var getRes = await fetch(api, { headers: hdr, cache: 'no-store' });
    var sha = null, remote = null;
    if (getRes.ok) {
      var meta = await getRes.json(); sha = meta.sha;
      if (sha !== base.sha) {
        var txt;
        if (meta.content && meta.content.trim()) txt = ghDecode(meta.content);
        else {
          var bRes = await fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/git/blobs/' + sha, { headers: hdr, cache: 'no-store' });
          if (!bRes.ok) throw new Error('Could not read current ' + file + ' (blob HTTP ' + bRes.status + ')');
          txt = ghDecode((await bRes.json()).content);
        }
        remote = JSON.parse(txt);
        if (!Array.isArray(remote)) throw new Error(file + ' on GitHub is not a list; not overwriting.');
      }
    } else if (getRes.status !== 404) {
      throw new Error('Could not read current ' + file + ' (HTTP ' + getRes.status + ')');
    }
    var local = getLocal() || [];
    var next = remote ? ghMerge3(base.map, local, remote, keyFn, both) : local;
    // Shrink guard: never let one save drop more than half of a sizeable file.
    var before = remote ? remote.length : Object.keys(base.map).length;
    if (before >= 10 && next.length < before * 0.5) {
      return { ok: false, reason: 'Blocked: this save would shrink ' + file + ' from ' + before + ' to ' + next.length + ' items. Nothing was changed on GitHub.' };
    }
    if (remote) setLocal(next);
    var sent = JSON.stringify(next); // edits made while this save is in flight must still count as unsaved
    var payload = { message: 'Update ' + file, content: btoa(unescape(encodeURIComponent(sent))) };
    if (sha) payload.sha = sha;
    var putRes = await fetch(api, { method: 'PUT', headers: { 'Authorization': 'token ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (!putRes.ok) {
      if (putRes.status === 409 && _attempt < 3) {
        await lbDelay(ghBackoff(_attempt));
        return ghSafeWriteArray(file, getLocal, setLocal, keyFn, _attempt + 1, both);
      }
      var errBody = await putRes.json().catch(function(){ return {}; });
      throw new Error('GitHub rejected the save (HTTP ' + putRes.status + '): ' + (errBody.message || 'unknown error'));
    }
    var putJson = await putRes.json().catch(function(){ return {}; });
    ghSetBase(file, putJson.content && putJson.content.sha, JSON.parse(sent), keyFn);
    return { ok: true, merged: !!remote };
  } catch(e) {
    console.error(file + ' sync failed', e);
    return { ok: false, reason: e.message };
  }
}
function _postKey(p) { return p.id; }
function _boardKey(b) { return b.id; }
function _trashKey(t) { return t.post ? t.post.id : t.deletedAt; }

function syncPostsToGitHub() { return ghSerialize(function() { return _syncPostsRaw(0); }); }
async function _syncPostsRaw(_attempt) {
  scheduleVectors();
  try { localStorage.setItem('m2_posts_cache', JSON.stringify(SEED_POSTS)); }
  catch(e) { try { localStorage.removeItem('m2_posts_cache'); } catch(e2){} }
  return ghSafeWriteArray('posts.json', function() { return SEED_POSTS; }, function(v) { SEED_POSTS = v; try { localStorage.setItem('m2_posts_cache', JSON.stringify(v)); } catch(e){} }, _postKey, 0, mergePost);
}
function getCrops() { try { return JSON.parse(localStorage.getItem('m2_crops') || '{}'); } catch(e) { return {}; } }
function getCrop(id) { return getCrops()[id] || null; }

var BOARDS = [];
var boardsReady = false;

// Boards were the last piece still using pure localStorage — this brings
// them in line with posts.json's architecture. Because boards have been
// diverging across devices for a while (real board data exists on more than
// one device already), the very first sync needs a conscious choice rather
// than silently picking a winner — see the confirm() below.
async function loadAllBoards() {
  try {
    var cached = localStorage.getItem('m2_boards_cache');
    if (cached) BOARDS = JSON.parse(cached);
  } catch(e) { /* ignore corrupt cache */ }

  var token = getGhToken();
  var headers = { 'Accept': 'application/vnd.github.v3+json' };
  if (token) headers['Authorization'] = 'token ' + token;
  try {
    var res = await fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/contents/data/boards.json', { headers: headers, cache: 'no-store' });
    var remoteData = null;
    if (res.ok) {
      var meta = await res.json();
      var jsonStr;
      if (meta.content && meta.content.trim()) {
        jsonStr = decodeURIComponent(escape(atob(meta.content.replace(/\n/g, ''))));
      } else {
        // Empty inline content (file grew past the Contents API inline limit) —
        // fetch full body via the blob API by SHA.
        var bRes = await fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/git/blobs/' + meta.sha, { headers: headers, cache: 'no-store' });
        var bBlob = await bRes.json();
        jsonStr = decodeURIComponent(escape(atob(bBlob.content.replace(/\n/g, ''))));
      }
      remoteData = JSON.parse(jsonStr);
      if (Array.isArray(remoteData)) ghSetBase('boards.json', meta.sha, remoteData, _boardKey);
    } else if (res.status === 404) {
      ghSetBase('boards.json', null, [], _boardKey);
    }
    if (res.status === 404) remoteData = [];
    if (Array.isArray(remoteData)) {
      BOARDS = remoteData;
      localStorage.setItem('m2_boards_cache', JSON.stringify(BOARDS));
    }
  } catch(e) {
    console.warn('Could not fetch boards.json from GitHub — using local cache (may be stale)', e);
  }
  boardsReady = true;
}

function syncBoardsToGitHub() { return ghSerialize(function() { return _syncBoardsRaw(0); }); }
async function _syncBoardsRaw(_attempt) {
  try { localStorage.setItem('m2_boards_cache', JSON.stringify(BOARDS)); } catch(e) {}
  return ghSafeWriteArray('boards.json', function() { return BOARDS; }, function(v) { BOARDS = v; try { localStorage.setItem('m2_boards_cache', JSON.stringify(v)); } catch(e){} }, _boardKey, 0, mergeBoard);
}

// Boards changed in another tab or device show up when you come back to this one.
var _boardsPulledAt = 0;
function pullBoards() {
  if (!STORE_OK || VIEW_ONLY || !GH_BASE['boards.json'] || Date.now() - _boardsPulledAt < 3000) return Promise.resolve();
  _boardsPulledAt = Date.now();
  return ghSerialize(async function() {
    var r = await fetch(ghUrl('data/boards.json'), { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var meta = await r.json(), base = GH_BASE['boards.json'];
    if (meta.sha === base.sha) return;
    var txt = meta.content && meta.content.trim() ? meta.content : null;
    if (!txt) {
      var b = await fetch(REPO_API + '/git/blobs/' + meta.sha, { headers: ghHeaders(), cache: 'no-store' });
      if (!b.ok) throw new Error('blob HTTP ' + b.status);
      txt = (await b.json()).content;
    }
    var remote = JSON.parse(ghDecode(txt));
    if (!Array.isArray(remote)) throw new Error('boards.json is not a list');
    BOARDS = ghMerge3(base.map, BOARDS, remote, _boardKey, mergeBoard);
    ghSetBase('boards.json', meta.sha, remote, _boardKey);
    try { localStorage.setItem('m2_boards_cache', JSON.stringify(BOARDS)); } catch(e) {}
    refreshBoardsView();
  }).catch(function(e) { console.warn('board refresh failed', e); });
}
document.addEventListener('visibilitychange', function() { if (document.visibilityState === 'visible') pullBoards(); });
window.addEventListener('focus', pullBoards);
function getBoards() { return BOARDS; }
function saveBoards(b) {
  BOARDS = b;
  return syncBoardsToGitHub().then(function(r) {
    if (!r.ok) console.warn('Board change not permanently synced:', r.reason);
    else if (r.merged) refreshBoardsView();
    return r;
  });
}

// ─── RECENTLY DELETED (TRASH) ────────────────────────────────────────────────
// Deleting a photo no longer destroys it. Instead the full post object (plus
// which boards it was in) moves into trash.json for 7 days, restorable from
// the Deleted tab. The image file stays at images/{id}.jpg the whole time —
// so trash thumbnails still render and restore is a pure JSON operation. The
// file itself is only deleted when the trash entry expires or is purged.
var TRASH = [];
var trashReady = false;
var TRASH_TTL_MS = 7 * 24 * 3600 * 1000;

async function loadTrashFromGitHub() {
  try {
    var cached = localStorage.getItem('m2_trash_cache');
    if (cached) TRASH = JSON.parse(cached);
  } catch(e) {}
  try {
    var token = getGhToken();
    var headers = { 'Accept': 'application/vnd.github.v3+json' };
    if (token) headers['Authorization'] = 'token ' + token;
    var res = await fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/contents/data/trash.json', { headers: headers, cache: 'no-store' });
    if (res.status === 404) { TRASH = []; ghSetBase('trash.json', null, [], _trashKey); trashReady = true; return; }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    var meta = await res.json();
    var jsonStr;
    if (meta.content && meta.content.trim()) {
      jsonStr = decodeURIComponent(escape(atob(meta.content.replace(/\n/g, ''))));
    } else {
      var blobRes = await fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/git/blobs/' + meta.sha, { headers: headers, cache: 'no-store' });
      var blob = await blobRes.json();
      jsonStr = decodeURIComponent(escape(atob(blob.content.replace(/\n/g, ''))));
    }
    var data = JSON.parse(jsonStr);
    if (Array.isArray(data)) { TRASH = data; ghSetBase('trash.json', meta.sha, data, _trashKey); }
    try { localStorage.setItem('m2_trash_cache', JSON.stringify(TRASH)); } catch(e) {}
  } catch(e) {
    console.warn('Could not fetch trash.json — using local cache', e);
  }
  trashReady = true;
}

function syncTrashToGitHub() { return ghSerialize(function() { return _syncTrashRaw(0); }); }
async function _syncTrashRaw(_attempt) {
  try { localStorage.setItem('m2_trash_cache', JSON.stringify(TRASH)); } catch(e) {}
  return ghSafeWriteArray('trash.json', function() { return TRASH; }, function(v) { TRASH = v; try { localStorage.setItem('m2_trash_cache', JSON.stringify(v)); } catch(e){} }, _trashKey);
}

// The one true delete path. Removes the post from the collection and all
// boards, records it in trash, and syncs everything in strict serial order.
function trashPost(postId) {
  var post = SEED_POSTS.find(function(p) { return p.id === postId; });
  if (!post) return Promise.resolve({ ok: false, reason: 'Post not found.' });
  var boardIds = getBoards().filter(function(b) { return (b.postIds || []).indexOf(postId) >= 0; }).map(function(b) { return b.id; });
  SEED_POSTS = SEED_POSTS.filter(function(p) { return p.id !== postId; });
  var boards = getBoards();
  boards.forEach(function(b) { b.postIds = (b.postIds || []).filter(function(pid) { return pid !== postId; }); });
  BOARDS = boards;
  deleteCrop(postId);
  TRASH.push({ post: post, boardIds: boardIds, deletedAt: Date.now() });
  try { localStorage.setItem('m2_trash_cache', JSON.stringify(TRASH)); } catch(e) {}
  // Serialized writes: posts.json (source of truth) → boards.json → trash.json.
  // The image file is intentionally NOT touched — it lives on until the trash
  // entry expires, keeping the Deleted tab thumbnail alive and restore trivial.
  return syncPostsToGitHub().then(function(r) {
    if (!r.ok) throw new Error('posts.json did not save: ' + r.reason);
    return syncBoardsToGitHub();
  }).then(function(r) {
    if (!r.ok) throw new Error('boards.json did not save: ' + r.reason);
    return syncTrashToGitHub();
  }).then(function(r) {
    if (!r.ok) throw new Error('trash.json did not save: ' + r.reason);
    return { ok: true };
  }).catch(function(e) {
    return { ok: false, reason: e.message };
  });
}

function restoreFromTrash(postId) {
  var idx = TRASH.findIndex(function(t) { return t.post && t.post.id === postId; });
  if (idx < 0) return Promise.resolve({ ok: false, reason: 'Not in trash.' });
  var entry = TRASH[idx];
  TRASH.splice(idx, 1);
  if (!SEED_POSTS.some(function(p) { return p.id === postId; })) SEED_POSTS.push(entry.post);
  var boards = getBoards();
  (entry.boardIds || []).forEach(function(bid) {
    var b = boards.find(function(x) { return x.id === bid; });
    if (b) { b.postIds = b.postIds || []; if (b.postIds.indexOf(postId) < 0) b.postIds.push(postId); }
  });
  BOARDS = boards;
  return syncPostsToGitHub().then(function(r) {
    if (!r.ok) throw new Error('posts.json did not save: ' + r.reason);
    return syncBoardsToGitHub();
  }).then(function(r) {
    if (!r.ok) throw new Error('boards.json did not save: ' + r.reason);
    return syncTrashToGitHub();
  }).then(function(r) {
    if (!r.ok) throw new Error('trash.json did not save: ' + r.reason);
    return { ok: true };
  }).catch(function(e) {
    return { ok: false, reason: e.message };
  });
}

// Permanently remove one trash entry: entry first, then its image file.
function deleteForeverFromTrash(postId) {
  var idx = TRASH.findIndex(function(t) { return t.post && t.post.id === postId; });
  if (idx < 0) return Promise.resolve({ ok: false, reason: 'Not in trash.' });
  var entry = TRASH[idx];
  TRASH.splice(idx, 1);
  return syncTrashToGitHub().then(function(r) {
    if (!r.ok) throw new Error('trash.json did not save: ' + r.reason);
    return deleteImageFileFromGitHub(entry.post);
  }).then(function() {
    return { ok: true };
  }).catch(function(e) {
    return { ok: false, reason: e.message };
  });
}

// Run once at boot: expire anything older than 7 days. Image files for expired
// entries are deleted (best-effort), then trash.json is written once.
function purgeExpiredTrash() {
  var now = Date.now();
  var expired = TRASH.filter(function(t) { return now - (t.deletedAt || 0) > TRASH_TTL_MS; });
  if (!expired.length) return Promise.resolve();
  var previous = TRASH;
  TRASH = TRASH.filter(function(t) { return now - (t.deletedAt || 0) <= TRASH_TTL_MS; });
  // Record the purge first; delete image files only once trash.json saved.
  return syncTrashToGitHub().then(function(r) {
    if (!r || !r.ok) { TRASH = previous; return; }
    var chain = Promise.resolve();
    expired.forEach(function(t) {
      chain = chain.then(function() { return deleteImageFileFromGitHub(t.post); });
    });
    return chain;
  }).then(function() {
    if (document.getElementById('deletedPage').style.display !== 'none') renderDeleted();
  });
}

// ─── CANVAS STATE ────────────────────────────────────────────────────────────
var CANVAS_DATA = {}; // { boardId: { items: [...] } }

// Same protection as photos and boards: if another device saved since this one
// loaded, the two versions are merged item by item before writing.
var CANVAS_BASE = null; // { sha, boards: { boardId: { itemId: json } } }
function setCanvasBase(sha, data) {
  var b = {};
  Object.keys(data).forEach(function(k) { b[k] = ghMapOf((data[k] || {}).items || [], _postKey); });
  CANVAS_BASE = { sha: sha, boards: b };
}
async function fetchCanvas(headers) {
  var res = await fetch(ghUrl('data/canvas.json'), { headers: headers, cache: 'no-store' });
  if (res.status === 404) return { sha: null, data: {} };
  if (!res.ok) throw new Error('Cannot read canvas.json (HTTP ' + res.status + ')');
  var meta = await res.json(), txt = meta.content;
  if (!txt || !txt.trim()) {
    var b = await fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/git/blobs/' + meta.sha, { headers: headers, cache: 'no-store' });
    if (!b.ok) throw new Error('Cannot read canvas.json (blob HTTP ' + b.status + ')');
    txt = (await b.json()).content;
  }
  return { sha: meta.sha, data: JSON.parse(ghDecode(txt)) || {} };
}
async function loadCanvasFromGitHub() {
  try {
    var r = await fetchCanvas(ghHeaders());
    CANVAS_DATA = r.data; setCanvasBase(r.sha, r.data);
    try { localStorage.setItem('m2_canvas_cache', JSON.stringify(CANVAS_DATA)); } catch(e) {}
  } catch(e) {
    try { CANVAS_DATA = JSON.parse(localStorage.getItem('m2_canvas_cache') || '{}'); } catch(e2) {}
    console.warn('canvas.json load failed, using cache', e);
  }
}
function mergeCanvas(remote) {
  var out = {};
  Object.keys(Object.assign({}, remote, CANVAS_DATA)).forEach(function(k) {
    var local = (CANVAS_DATA[k] || {}).items || [], far = (remote[k] || {}).items || [];
    out[k] = Object.assign({}, remote[k], CANVAS_DATA[k], { items: ghMerge3(CANVAS_BASE.boards[k] || {}, local, far, _postKey) });
  });
  return out;
}
// Picks up canvas changes from another device when this tab is opened again.
var _canvasPulledAt = 0;
function pullCanvas() {
  if (!STORE_OK || VIEW_ONLY || !CANVAS_BASE || Date.now() - _canvasPulledAt < 3000) return Promise.resolve();
  _canvasPulledAt = Date.now();
  return ghSerialize(async function() {
    var r = await fetchCanvas(ghHeaders());
    if (r.sha === CANVAS_BASE.sha) return;
    CANVAS_DATA = mergeCanvas(r.data);
    setCanvasBase(r.sha, r.data);
    cvRebase();
    try { localStorage.setItem('m2_canvas_cache', JSON.stringify(CANVAS_DATA)); } catch(e) {}
    refreshCanvasView();
  }).catch(function(e) { console.warn('canvas refresh failed', e); });
}
document.addEventListener('visibilitychange', function() { if (document.visibilityState === 'visible') pullCanvas(); });

function syncCanvasToGitHub() { return ghSerialize(function() { return _syncCanvasRaw(0); }); }
async function _syncCanvasRaw(_attempt) {
  _attempt = _attempt || 0;
  if (VIEW_ONLY) return { ok: false, reason: 'View-only mode' };
  try { localStorage.setItem('m2_canvas_cache', JSON.stringify(CANVAS_DATA)); } catch(e) {}
  var token = getGhToken();
  if (!token) return { ok: false, reason: 'No GitHub token' };
  if (!CANVAS_BASE) return { ok: false, reason: 'The canvas never loaded from GitHub on this device, so saving is blocked to protect it. Reload and try again.' };
  try {
    var cur = await fetchCanvas(ghHeaders());
    if (cur.sha !== CANVAS_BASE.sha) {
      CANVAS_DATA = mergeCanvas(cur.data);
      setCanvasBase(cur.sha, cur.data);
      cvRebase();
      refreshCanvasView();
    }
    var sent = JSON.stringify(CANVAS_DATA);
    var payload = { message: 'Update canvas.json', content: btoa(unescape(encodeURIComponent(sent))) };
    if (cur.sha) payload.sha = cur.sha;
    var putRes = await fetch(ghUrl('data/canvas.json'), { method: 'PUT', headers: { 'Authorization': 'token ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    if (!putRes.ok) {
      if (putRes.status === 409 && _attempt < 3) { await lbDelay(ghBackoff(_attempt)); return _syncCanvasRaw(_attempt + 1); }
      var err = await putRes.json().catch(function(){ return {}; });
      throw new Error('GitHub rejected canvas.json (HTTP ' + putRes.status + '): ' + (err.message || 'unknown'));
    }
    var done = await putRes.json();
    setCanvasBase(done.content && done.content.sha, JSON.parse(sent));
    return { ok: true };
  } catch(e) {
    console.error('canvas.json sync failed', e);
    return { ok: false, reason: e.message };
  }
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

// ─── PAIR ─────────────────────────────────────────────────────────────────────
// Two saved photos and one question. Answers live in data/pairs.json and show on both photos.
var PAIRS = [], pairNow = null;
function cachePairs() { try { localStorage.setItem('m2_pairs_cache', JSON.stringify(PAIRS)); } catch(e) {} }
// CONNECT: sixteen photos, he taps the ones that belong together. Each round is kept in data/links.json.
var LINKS = [], _linkMap = null, _linkRound = null, _linkTimer = null, _linkSeen = {};
function cacheLinks() { try { localStorage.setItem('m2_links_cache', JSON.stringify(LINKS)); } catch(e) {} }
async function loadLinks() {
  try { LINKS = JSON.parse(localStorage.getItem('m2_links_cache') || '[]'); } catch(e) { LINKS = []; }
  _linkMap = null;
  try {
    var r = await fetch(ghUrl('data/links.json'), { headers: ghHeaders(), cache: 'no-store' }), remote = [], sha = null;
    if (r.ok) { var meta = await r.json(); remote = JSON.parse(ghDecode(meta.content) || '[]'); sha = meta.sha; }
    else if (r.status !== 404) throw new Error('HTTP ' + r.status); // 404: he has not connected anything yet
    var pending = LINKS.filter(function(n) { return n.pending && !remote.some(function(x) { return x.id === n.id; }); });
    ghSetBase('links.json', sha, remote, _postKey);
    LINKS = remote.concat(pending); _linkMap = null; cacheLinks();
    if (pending.length) syncLinks();
  } catch(e) { console.warn('connections not loaded, using this device', e); }
}
function syncLinks() {
  clearTimeout(_linkTimer); _linkTimer = null;
  return ghSerialize(async function() {
    var sent = LINKS.filter(function(n) { return n.pending; });
    sent.forEach(function(n) { delete n.pending; });
    var r = await ghSafeWriteArray('links.json', function() { return LINKS; }, function(v) { LINKS = v; _linkMap = null; }, _postKey);
    if (!r.ok) { sent.forEach(function(n) { n.pending = true; }); notSynced(r.reason); }
    cacheLinks();
    return r;
  });
}
document.addEventListener('visibilitychange', function() { if (document.visibilityState === 'hidden' && _linkTimer) syncLinks(); });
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
  var labels = A.map(function(x, q) { // a name sits over the photos it holds most
    var l = tiles.filter(function(_, z) { return W[z][0].a === q; }); if (!l.length) return null;
    var cx = l.reduce(function(s, z) { return s + z.x; }, 0) / l.length, cy = l.reduce(function(s, z) { return s + z.y; }, 0) / l.length;
    var far = l.map(function(z) { return Math.hypot(z.x - cx, z.y - cy); }).sort(function(u, v) { return u - v; });
    return { a: q, x: cx, y: cy, r: far[Math.floor(far.length * 0.85)] + TILE * 0.7, n: l.length };
  }).filter(Boolean).sort(function(x, y) { return y.n - x.n; });
  return { tiles: tiles, fit: W, near: near, S: S, n: n, at: A, labels: labels, ix: ix };
}
async function loadPairs() {
  try { PAIRS = JSON.parse(localStorage.getItem('m2_pairs_cache') || '[]'); } catch(e) { PAIRS = []; }
  try {
    var r = await fetch(ghUrl('data/pairs.json'), { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var meta = await r.json(), remote = JSON.parse(ghDecode(meta.content) || '[]');
    var pending = PAIRS.filter(function(n) { return n.pending && !remote.some(function(x) { return x.id === n.id; }); });
    ghSetBase('pairs.json', meta.sha, remote, _postKey);
    PAIRS = remote.concat(pending);
    cachePairs();
    if (pending.length) syncPairs();
    if (document.getElementById('pairPage').style.display !== 'none') renderPairList();
  } catch(e) { console.warn('pairs not loaded, using this device', e); }
}
function syncPairs() {
  return ghSerialize(async function() {
    var sent = PAIRS.filter(function(n) { return n.pending; });
    sent.forEach(function(n) { delete n.pending; });
    var r = await ghSafeWriteArray('pairs.json', function() { return PAIRS; }, function(v) { PAIRS = v; }, _postKey);
    if (!r.ok) sent.forEach(function(n) { n.pending = true; });
    cachePairs();
    return r;
  });
}
function postById(id) { return getAllPosts().find(function(p) { return p.id === id; }); }

function match(p, term) {
  var hay = [p.username === 'unknown' ? '' : p.username, p.caption || '', p.notes || '', p.description || '', p.file_name || '', p.name || '', p.kind || '', p.image_text || '', p.purpose || '', p.source || ''].concat(p.colors || []).concat(p.hashtags || []).concat(p.visual_tags || []).concat(p.old_boards || []).concat(pairsOf(p.id).map(function(x) { return x.text; })).join(' ').toLowerCase();
  return term.split(/\s+/).every(function(t) { return hay.indexOf(t) >= 0; });
}

// INTERACTION LOG for randomized feed
function getLog() { try { return JSON.parse(localStorage.getItem('m2_log') || '{}'); } catch(e) { return {}; } }
function logInteraction(id, type) {
  var log = getLog();
  log[id] = log[id] || {};
  log[id][type] = Date.now();
  log[id].score = (log[id].score || 0) + (type === 'open' ? 1 : type === 'board' ? 3 : type === 'upload' ? 5 : type === 'keep' ? 2 : 0);
  localStorage.setItem('m2_log', JSON.stringify(log));
}
// LIKES. One heart, which also steers what Moody suggests.
function likedAt(p) { return Math.max(p.liked || 0, p.fav || 0); } // photos starred in 2.7 count as liked
var _marksTimer = null;
function saveMarks() {
  if (!_marksTimer) return;
  clearTimeout(_marksTimer); _marksTimer = null;
  syncPostsToGitHub().then(function(r) { if (!r.ok) notSynced(r.reason); });
}
document.addEventListener('visibilitychange', function() { if (document.visibilityState === 'hidden') saveMarks(); });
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

// BOARDS
// Opens are counted on this device and fade over two weeks. Adding a photo counts too, and is shared between devices.
function boardUse() { try { return JSON.parse(localStorage.getItem('m2_board_use') || '{}'); } catch(e) { return {}; } }
function noteBoardOpen(id) {
  var u = boardUse(), now = Date.now();
  u[id] = (u[id] || []).filter(function(t) { return now - t < 60 * 864e5; });
  if (!u[id].length || now - u[id][u[id].length - 1] > 6e4) u[id].push(now); // going back and forth is one visit
  u[id] = u[id].slice(-60);
  try { localStorage.setItem('m2_board_use', JSON.stringify(u)); } catch(e) {}
  syncUseSoon();
}
// Each device keeps its own list of opens in data/use.json, so two devices never overwrite each other.
var USE = [], _useTimer = null, _useSentAt = 0;
function deviceId() {
  var id = localStorage.getItem('m2_device');
  if (!id) { id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); try { localStorage.setItem('m2_device', id); } catch(e) {} }
  return id;
}
async function loadUse() {
  try { USE = JSON.parse(localStorage.getItem('m2_use_cache') || '[]'); } catch(e) { USE = []; }
  try {
    var r = await fetch(ghUrl('data/use.json'), { headers: ghHeaders(), cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var meta = await r.json(), remote = JSON.parse(ghDecode(meta.content) || '[]');
    ghSetBase('use.json', meta.sha, remote, _postKey); USE = remote;
    try { localStorage.setItem('m2_use_cache', JSON.stringify(USE)); } catch(e) {}
    var mine = USE.find(function(d) { return d.id === deviceId(); });
    if (JSON.stringify(mine ? mine.opens : {}) !== JSON.stringify(boardUse())) syncUseSoon();
  } catch(e) { console.warn('board use not loaded, using this device', e); }
}
function syncUseSoon() { clearTimeout(_useTimer); _useTimer = setTimeout(syncUse, Math.max(20000, _useSentAt + 6e5 - Date.now())); } // at most every 10 minutes
function syncUse() {
  clearTimeout(_useTimer); _useTimer = null;
  if (VIEW_ONLY || !STORE_OK || !GH_BASE['use.json']) return Promise.resolve();
  _useSentAt = Date.now();
  var me = { id: deviceId(), at: _useSentAt, opens: boardUse() };
  USE = USE.filter(function(d) { return d.id !== me.id && _useSentAt - (d.at || 0) < 90 * 864e5; }).concat(me);
  return ghSerialize(function() { return ghSafeWriteArray('use.json', function() { return USE; }, function(v) { USE = v; }, _postKey); }).then(function(r) { if (!r.ok) console.warn('board use not synced', r.reason); });
}
document.addEventListener('visibilitychange', function() { if (document.visibilityState === 'hidden' && _useTimer && Date.now() - _useSentAt > 6e4) syncUse(); });
function allUse() {
  var u = {}, me = deviceId(), mine = boardUse();
  function add(o) { Object.keys(o || {}).forEach(function(k) { u[k] = (u[k] || []).concat(o[k]); }); }
  add(mine); USE.forEach(function(d) { if (d.id !== me) add(d.opens); });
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

// Score every board against a post: tag overlap between the post's tags and
// the tags of images already in the board (exact tag match 3pts, shared word
// 1pt — same scheme as the Related strip), normalised so huge boards don't
// win on volume, plus a bonus for boards added-to recently.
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
// Photos he keeps in the same group or on the same board belong together, whatever their tags say.
function togetherness(id) {
  var s = {}, tied = linkMap()[id] || {};
  liveBoards().forEach(function(b) {
    if ((b.postIds || []).indexOf(id) < 0) return;
    b.postIds.forEach(function(i) { s[i] = Math.max(s[i] || 0, 0.3 / (1 + b.postIds.length / 80)); });
    (b.groups || []).forEach(function(g) { if (g.ids.indexOf(id) >= 0) g.ids.forEach(function(i) { s[i] = Math.max(s[i] || 0, 0.25 + 0.35 / (1 + g.ids.length / 80)); }); });
  });
  Object.keys(tied).forEach(function(i) { s[i] = (s[i] || 0) + 0.45 * tied[i]; });
  return s;
}

// Scrape post info from screenshot using Gemini 2.0 Flash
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
      if (PURPOSES.indexOf(parsed.purpose) < 0) parsed.purpose = '';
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
  // Determine the true next ID from the actual repo state and current posts
  // list — never trust a purely local counter, since it's meaningless across
  // devices/sessions and silently collides with real existing IDs (this is
  // the confirmed root cause behind the 061-078 corruption).
  var localMax = SEED_POSTS.reduce(function(m, p) { return Math.max(m, parseInt(p.id, 10) || 0); }, 1999); // old archive used ids below 2000
  var idCursor = localMax + 1;
  if (token) {
    try {
      say('Checking existing IDs…');
      var listRes = await fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/contents/images', {
        headers: { 'Authorization': 'token ' + token, 'Accept': 'application/vnd.github.v3+json' },
        cache: 'no-store'
      });
      if (listRes.ok) {
        var files = await listRes.json();
        var maxId = 0;
        files.forEach(function(f) {
          var m = f.name.match(/^(\d+)\.(jpg|jpeg|png)$/i);
          if (m) maxId = Math.max(maxId, parseInt(m[1], 10));
        });
        if (maxId > 0) idCursor = Math.max(idCursor, maxId + 1);
      }
    } catch(e) {
      console.warn('Could not verify next ID against GitHub, falling back to local count', e);
    }
  }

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
    while (!pushed && attempts < 5) {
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
        } else if (ghRes.status === 409) {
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
      purpose: opt.purpose || info.purpose || '', purpose_confirmed: !!opt.purpose,
      description: info.description || '', image_text: info.image_text || '', linked: normTags(info.linked), colors: extra.colors, pal: extra.pal, ratio: extra.ratio, thumb: thumb,
      added_at: new Date().toISOString(), taken_at: fm.taken_at || '', source: fm.source || 'file',
      set_members: [], notes: opt.note || '', fingerprint: fm.hash || '',
      image: 'https://raw.githubusercontent.com/' + GH_USER + '/' + GH_REPO + '/main/images/' + id + '.' + ext
    }));
  }

  SEED_POSTS = SEED_POSTS.concat(newPosts);
  resetSessionOrder();
  buildPills(); renderGrid();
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

// Delete the actual hosted image file for a post from the repo, so deleting a
// photo no longer leaves an orphaned file behind (the 553-vs-514 gap). Failure
// here is non-fatal — an orphan file is invisible in the app and was the old
// status quo anyway — so it's logged, never alerted. Retries once on 409.
function deleteImageFileFromGitHub(post) {
  return ghSerialize(async function() {
    await _deleteImageFileRaw(post, 0);
    if (post && post.thumb) await _deleteImageFileRaw({ id: post.id, image: post.thumb }, 0);
    if (post && post.original) await _deleteImageFileRaw({ id: post.id, image: post.original }, 0);
  });
}
function _deleteImageFileRaw(post, _attempt) {
  _attempt = _attempt || 0;
  var token = getGhToken();
  if (!token || !post || !post.image) return Promise.resolve();
  var m = post.image.match(/\/((?:images|thumbs|originals)\/[^\/?#]+)/);
  if (!m) return Promise.resolve();
  var path = m[1];
  return fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/contents/' + path, {
    headers: { 'Authorization': 'token ' + token, 'Accept': 'application/vnd.github.v3+json' },
    cache: 'no-store'
  }).then(function(r) {
    if (r.status === 404) return null; // already gone — nothing to do
    if (!r.ok) throw new Error('read failed (HTTP ' + r.status + ')');
    return r.json();
  }).then(function(meta) {
    if (!meta) return null;
    return fetch('https://api.github.com/repos/' + GH_USER + '/' + GH_REPO + '/contents/' + path, {
      method: 'DELETE',
      headers: { 'Authorization': 'token ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Delete image for post ' + post.id, sha: meta.sha })
    });
  }).then(function(delRes) {
    if (delRes && !delRes.ok) {
      if (delRes.status === 409 && _attempt < 3) {
        return lbDelay(ghBackoff(_attempt)).then(function() { return _deleteImageFileRaw(post, _attempt + 1); });
      }
      throw new Error('delete failed (HTTP ' + delRes.status + ')');
    }
  }).catch(function(e) {
    console.warn('Could not delete image file for post', post && post.id, e);
  });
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
    var cur = await fetch(ghUrl(path), { headers: ghHeaders(), cache: 'no-store' }), body = { message: message, content: b64 };
    if (cur.ok) { if (keepExisting) return; body.sha = (await cur.json()).sha; }
    else if (cur.status !== 404) throw new Error('HTTP ' + cur.status);
    var r = await fetch(ghUrl(path), { method: 'PUT', headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()), body: JSON.stringify(body) });
    if (r.ok) return;
    if ((r.status !== 409 && r.status !== 422) || i >= 3) throw new Error('GitHub rejected the save (HTTP ' + r.status + ')');
    await lbDelay(ghBackoff(i));
  }
}

// ── OLD PHOTOS (2026-12-17): swipe the collection archived on 2026-12-16 ─────
// Right adds a photo back, left leaves it out. Answers live in data/old_review.json.
// A job in the moody-data repo (tools/import_old.py there) copies the yes photos with their
// old tags, notes and board names, so Moody never has to stay open.
// Once every photo has an answer, the tab is gone.
var OLD_TOTAL = 711;
var OLD_SRC = 'https://raw.githubusercontent.com/christiansolar2000-dot/lookbook/4c5fbaecfbfe54d6e65467e295635ab721d5dd94/';
var OLD_REVIEW = [];      // { id, keep: true | false | null (undone), at }

function oldAnswer(id) { return OLD_REVIEW.find(function(d) { return d.id === id; }); }
function oldLeft() {
  if (!oldReady) return 0;
  return Math.max(0, OLD_TOTAL - OLD_REVIEW.filter(function(d) { return d.keep !== null; }).length);
}
function oldImg(p) { return OLD_SRC + 'images/' + p.image.split('?')[0].split('/').pop(); }
function cacheOldReview() { try { localStorage.setItem('m2_old_review_cache', JSON.stringify(OLD_REVIEW)); } catch(e) {} }

async function loadOldReview() {
  if (VIEW_ONLY || !STORE_OK) return;
  try {
    var r = await fetch(ghUrl('data/old_review.json'), { headers: ghHeaders(), cache: 'no-store' }), remote = [], sha = null;
    if (r.ok) { var meta = await r.json(); sha = meta.sha; remote = JSON.parse(ghDecode(meta.content) || '[]'); }
    else if (r.status !== 404) throw new Error('HTTP ' + r.status);
    ghSetBase('old_review.json', sha, remote, _postKey);
    // Answers given here but not saved before Moody closed: the newest answer wins.
    var cached = [], by = {}, unsaved = false;
    try { cached = JSON.parse(localStorage.getItem('m2_old_review_cache') || '[]'); } catch(e) {}
    remote.forEach(function(d) { by[d.id] = d; });
    cached.forEach(function(d) {
      var o = by[d.id];
      if (!o || d.at > o.at) { by[d.id] = d; unsaved = true; }
    });
    OLD_REVIEW = Object.keys(by).map(function(k) { return by[k]; });
    oldReady = true; cacheOldReview();
    if (unsaved) { _oldEdits++; saveOldReview(); }
    if (document.getElementById('sortPage').style.display !== 'none') updateSortFilterPills();
  } catch(e) { console.warn('old photo answers not loaded', e); }
}
function oldPosts() {
  if (OLD_POSTS) return Promise.resolve(OLD_POSTS);
  if (!_oldLoad) _oldLoad = Promise.all(['posts.json', 'boards.json'].map(function(f) {
    return fetch(OLD_SRC + f).then(function(r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  })).then(function(a) {
    var names = {};
    a[1].forEach(function(b) { (b.postIds || []).forEach(function(id) { (names[id] = names[id] || []).push(b.name); }); });
    a[0].forEach(function(p) { p.id = String(p.id); p.old_boards = names[p.id] || []; });
    OLD_POSTS = a[0];
    return OLD_POSTS;
  }).catch(function(e) { _oldLoad = null; throw e; });
  return _oldLoad;
}
function saveOldReviewSoon() { if (!_oldSaveTimer) _oldSaveTimer = setTimeout(saveOldReview, 5000); }
function saveOldReview() {
  clearTimeout(_oldSaveTimer); _oldSaveTimer = null;
  var upTo = 0;
  return ghSerialize(function() {
    upTo = _oldEdits;
    // A copy, so a swipe made while this is being sent is not counted as sent.
    return ghSafeWriteArray('old_review.json', function() { return JSON.parse(JSON.stringify(OLD_REVIEW)); }, function(v) { OLD_REVIEW = v; cacheOldReview(); }, _postKey);
  }).then(function(r) {
    _oldProblem = !r.ok;
    if (r.ok) { _oldSaved = Math.max(_oldSaved, upTo); if (oldWaiting()) checkInboxLater(); }
    else if (!_oldSaveTimer) _oldSaveTimer = setTimeout(saveOldReview, 20000);
    oldStatus();
    return r;
  });
}
// Closing Moody right after a swipe: send the last picks in one request that outlives the page.
// If it does not get through, they are still on this phone and go out on the next open.
document.addEventListener('visibilitychange', function() {
  var base = GH_BASE['old_review.json'];
  if (document.visibilityState !== 'hidden' || !base || _oldEdits === _oldSaved) return;
  var body = { message: 'Update old_review.json', content: btoa(JSON.stringify(OLD_REVIEW)) };
  if (base.sha) body.sha = base.sha;
  try { fetch(ghUrl('data/old_review.json'), { method: 'PUT', keepalive: true, headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()), body: JSON.stringify(body) }).catch(function() {}); } catch(e) {}
});
// Picks from this visit that have not arrived in the collection yet.
function oldWaiting() {
  var have = {};
  SEED_POSTS.forEach(function(p) { if (p.old_id) have[p.old_id] = true; });
  return Object.keys(_oldFresh).filter(function(id) { return !have[id]; }).length;
}
function checkInboxLater() { clearTimeout(_inboxTimer); _inboxTimer = setTimeout(function() { if (document.visibilityState === 'visible') checkInbox(); }, 30000); }
// An undo that came after the photo was copied: the copy goes to Recently Deleted.
function dropUndone() {
  SEED_POSTS.filter(function(p) { return p.old_id && _oldUndone[p.old_id]; }).forEach(function(p) {
    delete _oldUndone[p.old_id];
    trashPost(p.id).then(function(r) { if (!r.ok) console.warn('copy not removed', p.id, r.reason); });
  });
}
function boardPosts(b) { var ids = {}; (b.postIds || []).forEach(function(i) { ids[i] = true; }); return getAllPosts().filter(function(p) { return ids[p.id]; }); }
function unsortedCount() {
  var on = {}; getBoards().forEach(function(b) { (b.postIds || []).forEach(function(i) { on[i] = true; }); });
  return getAllPosts().filter(function(p) { return !on[p.id] && !p.purpose_confirmed; }).length;
}
function usedRank() {
  var u = allUse(), now = Date.now();
  return getBoards().map(function(b) { return { id: b.id, s: (u[b.id] || []).reduce(function(t, x) { return t + Math.exp(-(now - x) / (14 * 864e5)); }, 0) + 2 * Math.exp(-(now - (b.lastAddedAt || 0)) / (5 * 864e5)) }; }).sort(function(a, b) { return b.s - a.s; }).map(function(x) { return x.id; });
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
function likeRank(id, pool) {
  var me = postById(id), df = {}, all = getAllPosts(), v = vecOf(id);
  if (!me) return [];
  var near = togetherness(id);
  function tags(p) { return Array.from(new Set(normTags((p.visual_tags || []).concat(p.hashtags || [])))); }
  all.forEach(function(p) { tags(p).forEach(function(t) { df[t] = (df[t] || 0) + 1; }); });
  var mine = tags(me), full = mine.reduce(function(s, t) { return s + Math.log(1 + all.length / df[t]); }, 0) || 1;
  return pool.filter(function(p) { return p.id !== id; }).map(function(p) {
    var ts = tags(p), w = vecOf(p.id), s = mine.reduce(function(a, t) { return a + (ts.indexOf(t) >= 0 ? Math.log(1 + all.length / df[t]) : 0); }, 0) / full; // a rare tag in common says more
    return { p: p, s: s + 0.7 * palMatch(me.pal, p.pal) + (v && w && v.length === w.length ? 0.8 * dot(v, w) : 0) + (near[p.id] || 0) };
  }).sort(function(a, b) { return b.s - a.s; }).slice(0, 90).map(function(x) { return x.p; });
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
