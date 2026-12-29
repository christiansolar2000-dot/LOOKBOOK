// Moody image loader. Photos live in a private GitHub repo, so a plain <img> cannot
// open them. This worker fetches them with the key saved on this device and keeps a copy.
var IMG = /^\/christiansolar2000-dot\/moody-data\/main\/((?:images|thumbs|originals)\/[^?#]+)$/;
self.addEventListener('install', function() { self.skipWaiting(); });
self.addEventListener('activate', function(e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function(e) {
  var u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.hostname !== 'raw.githubusercontent.com') return;
  var m = u.pathname.match(IMG);
  if (m) e.respondWith(photo(e.request.url, m[1]));
});
async function photo(url, path) {
  var store = await caches.open('moody-img'), hit = await store.match(url);
  if (hit) return hit;
  var k = await (await caches.open('moody-key')).match('key');
  if (!k) return new Response('', { status: 401 });
  try {
    var r = await fetch('https://api.github.com/repos/christiansolar2000-dot/moody-data/contents/' + path, {
      headers: { 'Authorization': 'token ' + await k.text(), 'Accept': 'application/vnd.github.raw+json' }, cache: 'no-store'
    });
    if (!r.ok) return new Response('', { status: r.status });
    var out = new Response(await r.blob(), { headers: { 'Content-Type': /\.png$/i.test(path) ? 'image/png' : 'image/jpeg' } });
    try { await store.put(url, out.clone()); } catch(e) { /* storage full: still show it */ }
    return out;
  } catch(e) { return new Response('', { status: 504 }); }
}
