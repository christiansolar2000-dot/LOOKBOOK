// A made-up library for the checks: 130 flat pictures, 5 boards, groups three levels deep. No real photo, name or note is in here.
const zlib = require('zlib');
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const DAY = 864e5, NOW = Date.now();

function crc(b) { let c, t = crc.t || (crc.t = Array.from({ length: 256 }, (_, n) => { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; })), r = 0xffffffff; for (const x of b) r = t[(r ^ x) & 255] ^ (r >>> 8); return (r ^ 0xffffffff) >>> 0; }
function chunk(type, d) { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(type, 4, 'latin1'); d.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + d.length)), 8 + d.length); return b; }
function png(w, h, at) { // at(x, y) gives [r, g, b]
  const raw = Buffer.alloc((w * 3 + 1) * h); let o = 0;
  for (let y = 0; y < h; y++) { raw[o++] = 0; for (let x = 0; x < w; x++) { const c = at(x, y); raw[o++] = c[0]; raw[o++] = c[1]; raw[o++] = c[2]; } }
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
}
const rgb = h => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));

// kind: words, two colors, color name, shape, how many, days ago
const KINDS = [
  ['check', ['pattern', 'check', 'fabric', 'square'], ['b3261e', '1a1a1a'], 'red', 1, 34, 4],
  ['dots', ['pattern', 'dots', 'fabric', 'round'], ['4f7d4a', 'd8d2b0'], 'green', 1, 36, 4],
  ['jacket', ['clothing', 'jacket', 'leather', 'black'], ['1a1a1a', '8f8f8f'], 'black', 1.3, 18, 9],
  ['shoe', ['clothing', 'shoe', 'heel', 'white'], ['fafafa', '3c64a0'], 'white', 1, 12, 7],
  ['poster', ['poster', 'type', 'music', 'yellow'], ['e3c23c', '1a1a1a'], 'yellow', 1.4, 16, 12],
  ['painting', ['painting', 'portrait', 'oil', 'blue'], ['3c64a0', 'dd9cb0'], 'blue', 1.25, 14, 10]
];

module.exports = function (raw) {
  const files = {}, posts = [], vectors = [], by = {}, axis = {};
  KINDS.forEach((k, i) => { axis[k[0]] = Array.from({ length: 256 }, () => rnd() - 0.5); });
  let id = 2000;
  const add = (k, n, days) => {
    const p = String(id++), r = k[4] * (0.95 + rnd() * 0.1), w = 120, h = Math.round(w * r), a = rgb(k[2][0]), b = rgb(k[2][1]), s = 8 + Math.floor(rnd() * 14), g = Math.floor(rnd() * 40);
    const at = k[0] === 'check' ? (x, y) => ((x / s | 0) + (y / s | 0)) % 2 ? a : b : k[0] === 'dots' ? (x, y) => Math.hypot(x % s - s / 2, y % s - s / 2) < s / 3 ? a : b : (x, y) => x > 20 + g / 3 && x < 100 - g / 3 && y > 20 && y < h - 20 - g ? a : b;
    files['images/' + p + '.jpg'] = files['thumbs/' + p + '.jpg'] = png(w, h, at);
    const tags = k[1].concat(n % 3 ? [] : ['mark' + p]), text = 'A made-up ' + k[0] + ' number ' + n + '.';
    posts.push({ id: p, username: 'unknown', caption: '', hashtags: [], post_date: '', post_key: 'unknown_' + p, visual_tags: tags, purpose: 'Inspiration', purpose_confirmed: true, description: text, image_text: '', linked: k[0] === 'jacket' ? ['motorcycle'] : [], colors: [k[3]],
      thumb: raw + 'thumbs/' + p + '.jpg', image: raw + 'images/' + p + '.jpg', added_at: new Date(NOW - days * DAY - n * 6e4).toISOString(), taken_at: '', source: 'shared', set_members: [], notes: '', fingerprint: 'f' + p, pal: [[k[2][0], 60], [k[2][1], 40]], ratio: Math.round(h / w * 1000) / 1000 });
    const v = axis[k[0]].map(x => x + (rnd() - 0.5) * 0.35), m = Math.max(...v.map(Math.abs));
    vectors.push({ id: p, h: 'x', v: Buffer.from(v.map(x => Math.round(x / m * 127) & 255)).toString('base64') });
    (by[k[0]] = by[k[0]] || []).push(p); return p;
  };
  KINDS.forEach(k => { for (let n = 0; n < k[5]; n++) add(k, n, k[6]); });
  const half = (l, a, b) => l.slice(a, b), day = d => NOW - d * DAY;
  const boards = [
    { id: '11', name: 'Swatches', postIds: by.check.concat(by.dots), pinned: day(3), lastAddedAt: day(4), pins: [by.dots[3]], groups: [
      { id: 'g1', name: 'Checks', ids: by.check.slice(), pinned: false, parent: null }, { id: 'g2', name: 'Dots', ids: half(by.dots, 0, 10), pinned: false, parent: null },
      { id: 'g3', name: 'Small dots', ids: half(by.dots, 10, 22), pinned: false, parent: 'g2' }, { id: 'g4', name: 'Tiny dots', ids: half(by.dots, 22, 30), pinned: false, parent: 'g3' }] },
    { id: '12', name: 'Clothes', postIds: by.jacket.concat(by.shoe), lastAddedAt: day(7), groups: [{ id: 'g5', name: 'Jackets', ids: half(by.jacket, 0, 8), pinned: false, parent: null }] },
    { id: '13', name: 'Posters', postIds: by.poster.slice(), lastAddedAt: day(10) },
    { id: '14', name: 'Paintings', postIds: by.painting.slice(), lastAddedAt: day(9) },
    { id: '15', name: 'Black things', postIds: half(by.jacket, 0, 6).concat(half(by.poster, 0, 3)), lastAddedAt: day(9) }
  ];
  // Saved in the last day: some on boards, five on none, so Sort has something to do.
  const fresh = []; KINDS.forEach((k, i) => { fresh.push(add(k, 90 + i, 0.02 * (i + 1))); });
  boards[1].postIds.push(fresh[2]); boards[3].postIds.push(fresh[5]);
  fresh.forEach((p, i) => { if (i !== 2 && i !== 5) { const x = posts.find(q => q.id === p); x.purpose_confirmed = false; } });
  // Deleted: nine long past their seven days, three recent. More than half are due, which once kept the trash from ever emptying.
  const trash = []; for (let n = 0; n < 12; n++) { const p = add(KINDS[4], 200 + n, 20), post = posts.pop(); vectors.pop(); trash.push({ post: post, boardIds: ['13'], deletedAt: n < 9 ? day(9) : day(1) }); by.poster.pop(); }
  const put = (n, o) => { files['data/' + n] = Buffer.from(JSON.stringify(o)); };
  put('posts.json', posts); put('boards.json', boards); put('trash.json', trash); put('vectors.json', vectors); put('notes.json', []); put('pairs.json', []); put('canvas.json', {}); put('use.json', []);
  return files;
};
