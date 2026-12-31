// The checks. Each one starts from the same fresh library.
const { check, is, until, open, settled, stored, saves, log, elsewhere, ask, wait, HOME } = require('./checks.js');
const nums = l => l.map(p => +p.id);

check('opens, draws photos and saves nothing but board use', async d => {
  await open(d); await until(d, () => document.querySelectorAll('#grid .card').length >= 20);
  is(await d.run(() => SEED_POSTS.length) === (await stored('posts.json')).length, 'photo count differs');
});
check('Sort: swipe up files, left skips, down deletes, undo brings back', async d => {
  await open(d); await d.run(() => showSort()); await until(d, () => sortQueue.length === 4 && document.getElementById('sortImg').complete);
  const mid = await d.run(() => { const r = document.getElementById('sortCard').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  const first = await d.run(() => ({ id: sortQueue[sortIndex].id, to: upTarget.id }));
  await d.drag(mid, [mid[0], mid[1] - 260]); await until(d, i => sortQueue[sortIndex] && sortQueue[sortIndex].id !== i, first.id); await wait(350);
  is(await d.run(f => getBoards().find(b => b.id === f.to).postIds.includes(f.id), first), 'swipe up did not file the photo');
  const second = await d.run(() => sortQueue[sortIndex].id); await d.drag(mid, [Math.max(6, mid[0] - 300), mid[1]]); await until(d, i => sortQueue[sortIndex] && sortQueue[sortIndex].id !== i, second); await wait(350);
  const third = await d.run(() => sortQueue[sortIndex].id); await d.drag(mid, [mid[0], mid[1] + 300]); await until(d, i => !SEED_POSTS.some(p => p.id === i), third); await wait(400);
  await d.run(() => sortUndo()); await until(d, i => SEED_POSTS.some(p => p.id === i), third); await wait(300); await d.run(() => leaveSort());
  await settled(d); const boards = await stored('boards.json'), posts = await stored('posts.json');
  is(boards.find(b => b.id === first.to).postIds.includes(first.id), 'the filed photo was not saved'); is(posts.some(p => p.id === third), 'the restored photo is missing from the stored list');
});
check('color search ranks by color', async d => {
  await open(d); await d.run(() => pickColor('#b3261e')); await wait(700);
  const top = await d.run(() => WALLS.grid.posts.slice(0, 20).map(p => p.colors[0])); is(top.filter(c => c === 'red').length >= 18, 'top 20 for red: ' + top.join());
});
check('boards inside boards open and count', async d => {
  await open(d); await d.run(() => openBoardFrom(null, '11', 'boards')); await until(d, () => document.querySelectorAll('#boardGrid .card').length > 10);
  is(await d.run(() => groupAll(getBoards()[0], 'g2').length) === 30, 'a group does not count what is inside its own groups');
});
check('pins and hearts are saved', async d => {
  await open(d); const id = await d.run(() => { pinBoard('13'); const i = SEED_POSTS[5].id; toggleMark(i, 'liked'); return i; }); await wait(2500); await settled(d);
  is((await stored('boards.json')).find(b => b.id === '13').pinned, 'pin not saved'); is((await stored('posts.json')).find(p => p.id === id).liked, 'heart not saved');
});
check('two devices keep each other\u2019s changes', async d => {
  await open(d); await elsewhere('boards.json', b => { b[2].postIds.push('2001'); b[2].name = 'Posters, renamed there'; });
  await d.run(() => { const b = getBoards().find(x => x.id === '13'); b.postIds.push('2002'); return saveBoards(getBoards()); }); await settled(d);
  const b = (await stored('boards.json')).find(x => x.id === '13'); is(b.name === 'Posters, renamed there' && b.postIds.includes('2001') && b.postIds.includes('2002'), 'something was lost: ' + JSON.stringify([b.name, b.postIds.slice(-3)]));
});
check('photos shared from the phone show up', async d => {
  await open(d); await elsewhere('posts.json', l => { l.push(Object.assign({}, l[0], { id: '2999', added_at: new Date().toISOString() })); });
  await d.run(() => { _lookedAt = 0; checkInbox(); }); await until(d, () => SEED_POSTS.some(p => p.id === '2999'));
});
check('a second start downloads only what changed', async d => {
  await open(d); await settled(d); await wait(500); await log(true); await open(d, { keep: true }); await wait(1200);
  const down = (await log()).filter(x => x.m === 'GET' && /git\/blobs|contents\/data\//.test(x.path) && !/use\.json/.test(x.path)); is(!down.length, 'downloaded again: ' + down.map(x => x.path).join(' '));
  await elsewhere('boards.json', b => { b[3].name = 'Paintings, new name'; }); await log(true); await open(d, { keep: true }); await until(d, () => getBoards().some(b => b.name === 'Paintings, new name'));
  is((await log()).filter(x => /git\/blobs/.test(x.path) && !/use\.json/.test(x.path)).length === 1, 'more than the one changed list was downloaded');
});
check('a heart downloads nothing', async d => {
  await open(d); await settled(d); await log(true); await d.run(() => toggleMark(SEED_POSTS[7].id, 'liked')); await wait(2600);
  const l = (await log()).filter(x => /gh|contents|git/.test(x.path)); is(l.length === 1 && l[0].m === 'PUT', 'calls: ' + l.map(x => x.m + ' ' + x.path).join(', '));
});
check('fast swipes are saved together, and leaving Sort saves at once', async d => {
  await open(d); await settled(d); const n = (await saves()).length; await d.run(() => { showSort(); setSortFilter('all'); }); await wait(500);
  for (let i = 0; i < 8; i++) { await d.run(() => sortQuick()); await wait(320); }
  const during = (await saves()).length - n; await d.run(() => leaveSort()); await wait(500); await settled(d); const all = (await saves()).slice(n).filter(x => x.path === 'data/boards.json').length;
  is(during <= 1 && all >= 1 && all <= 2, 'saves while swiping ' + during + ', in all ' + all);
  const here = await d.run(() => getBoards()), there = await stored('boards.json');
  is(here.length === there.length && here.every((b, i) => JSON.stringify(b.postIds) === JSON.stringify(there[i].postIds)), 'what is stored is not what is on screen');
});
check('a change that could not be saved survives closing Moody', async d => {
  await open(d); await settled(d); await ask('/_fail?n=99');
  await d.run(() => { const b = getBoards().find(x => x.id === '13'); b.postIds.push('2003'); saveBoards(getBoards()); toggleMark('2010', 'liked'); trashPost('2020'); }); await wait(2600);
  await elsewhere('boards.json', b => { b.find(x => x.id === '13').postIds.push('2004'); }); await ask('/_fail?n=0'); await open(d, { keep: true }); await settled(d);
  const b = (await stored('boards.json')).find(x => x.id === '13').postIds, p = await stored('posts.json');
  is(b.includes('2003') && b.includes('2004'), 'board lost a photo'); is(p.find(x => x.id === '2010').liked, 'heart lost'); is(!p.some(x => x.id === '2020') && (await stored('trash.json')).some(t => t.post.id === '2020'), 'delete lost');
  is(await d.run(() => !localStorage.getItem('m2_unsaved') || localStorage.getItem('m2_unsaved') === '{}'), 'still thinks something is unsaved');
});
check('the trash empties itself after seven days, in one save', async d => {
  await open(d); await settled(d); await wait(800); const t = await stored('trash.json'); is(t.length === 3, t.length + ' left in the trash');
  const c = await saves(); is(c.filter(x => x.verb === 'TREE').length === 1 && !c.some(x => x.verb === 'DELETE'), 'saves: ' + c.map(x => x.verb + ' ' + x.path).join(', '));
  is((await ask('/_file?path=images/' + t[0].post.id + '.jpg')).status === 200, 'a photo still in the trash lost its picture');
});
check('a wiped list is never saved over a full one', async d => {
  await open(d); await settled(d); const r = await d.run(() => { SEED_POSTS = SEED_POSTS.slice(0, 20); return save('posts.json'); }); is(!r.ok && /Blocked/.test(r.reason), 'it was saved'); is((await stored('posts.json')).length > 100, 'the stored list shrank');
});
check('use is kept by day, never by the minute', async d => {
  await elsewhere('use.json', u => { u.push({ id: 'old', at: Date.now() - 36e5, opens: { 11: [Date.now() - 36e5, Date.now() - 72e5] } }); });
  await open(d); await d.run(() => { openBoardFrom(null, '12', 'boards'); noteSeen('2001'); keepSeen(); return syncUse(); }); await settled(d);
  const u = await stored('use.json'), midnight = t => new Date(t).getHours() + new Date(t).getMinutes() === 0;
  is(u.length === 2 && u.every(x => midnight(x.at) && Object.values(x.opens).every(l => l.every(midnight))), 'exact times: ' + JSON.stringify(u).slice(0, 300)); is(Object.values(u.find(x => x.id !== 'old').seen).flat().includes('2001'), 'seen photo missing');
});
check('a merge keeps what this version does not know', async d => {
  await open(d); await elsewhere('boards.json', b => { b[0].groups[1].later = 'kept'; b[0].tone = 'red'; }); await d.run(() => { const b = getBoards()[0]; b.groups[1].name = 'Dots, renamed'; return saveBoards(getBoards()); }); await settled(d);
  const b = (await stored('boards.json'))[0]; is(b.groups[1].later === 'kept' && b.tone === 'red' && b.groups[1].name === 'Dots, renamed', JSON.stringify(b.groups[1]).slice(0, 200));
});
check('a dead key says so and loses nothing', async d => {
  await open(d); await settled(d); await d.run(() => localStorage.setItem('lb_gh_token', 'dead')); await d.go(HOME); await until(d, () => /no longer accepts/.test(document.getElementById('toast').textContent)); is(await d.run(() => SEED_POSTS.length) > 100, 'photos are gone from the screen');
});
const LIB = () => { const on = {}; getBoards().forEach(b => b.postIds.forEach(i => (on[i] = on[i] || []).push(b.id))); return { on, first: WALLS.grid.posts.slice(0, 24).map(p => ({ id: p.id, days: Math.round((Date.now() - Date.parse(p.added_at)) / 864e5) })) }; };
const most = (r, n) => { const c = {}; r.first.slice(0, n).forEach(p => (r.on[p.id] || []).forEach(b => { c[b] = (c[b] || 0) + 1; })); return Math.max(...Object.values(c)); };
check('All starts with new, related and long unseen photos, and no board takes over', async d => {
  await open(d); const r = await d.run(LIB), f = r.first.slice(0, 20), kinds = 'FNOFFNOFNFOFNOFNOFNO';
  is(f.filter(p => p.days === 0).length === 6, 'of the six new photos ' + f.filter(p => p.days === 0).length + ' are in the first 20'); is(f[0].days === 0, 'the first photo is not a new one'); is(most(r, 20) <= 6, 'one board has ' + most(r, 20) + ' of the first 20');
  const old = f.filter((p, i) => kinds[i] === 'O'); is(old.length === 6 && old.every(p => p.days >= 7), 'in the places for old photos: ' + old.map(p => p.days + ' days')); is(old.some(p => p.days === 12), 'the oldest photos are missing');
  f.forEach((p, i) => { if (kinds[i] === 'N') { const b = f.slice(0, i).reverse().find((q, k) => kinds[i - 1 - k] === 'F'); is(!(r.on[p.id] || []).some(x => (r.on[b.id] || []).includes(x)), 'a related photo comes from the same board'); } });
});
check('a photo he saw goes to the back of the line, and one he keeps out never comes back', async d => {
  await open(d); const old = await d.run(() => { const s = lastSeen(); return unseenLongest(getAllPosts(), s).slice(0, 6).map(p => p.id); });
  await d.run(l => { l.slice(0, 3).forEach(noteSeen); currentId = l[3]; toggleRest(); currentId = null; }, old); const next = await d.run(() => unseenLongest(getAllPosts(), lastSeen()).map(p => p.id));
  is(!next.includes(old[0]) && !next.includes(old[1]) && !next.includes(old[2]), 'a photo seen today is still in line'); is(!next.includes(old[3]), 'a photo he keeps out is still in line'); is(next.includes(old[4]), 'an unseen photo left the line');
  await settled(d); is((await stored('posts.json')).find(p => p.id === old[3]).rest === true, 'keeping it out was not saved');
});
check('Lately is a tab of its own, with new photos in it, and holds still', async d => {
  await open(d); await d.run(() => { ['2000', '2001', '2040'].forEach(i => logInteraction(i, 'open')); [...document.querySelectorAll('#lensPills .lens')].find(b => b.textContent === 'Lately').click(); }); await wait(300);
  const r = await d.run(LIB); is(r.first.length === 24 && r.first.filter(p => p.days === 0).length === 6, r.first.length + ' photos, ' + r.first.filter(p => p.days === 0).length + ' of six new ones'); is(most(r, 24) <= 8, 'one board has ' + most(r, 24) + ' of 24');
  await d.run(() => { toggleMark('2050', 'liked'); renderGrid(); }); is(JSON.stringify((await d.run(LIB)).first) === JSON.stringify(r.first), 'it changed while he looked'); await d.run(() => { toggleLately(); });
  is(await d.run(() => activeLens === 'all' && ![...document.querySelectorAll('#lensPills .lens')].some(b => b.textContent === 'Lately')), 'the tab is still there after turning it off'); await d.run(() => toggleLately());
});
check('related means meaning first, never color', async d => {
  await open(d); const r = await d.run(() => ['2071', '2101', '2116'].map(i => { const me = postById(i).visual_tags[1]; return likeRank(i, getAllPosts()).slice(0, 10).filter(p => p.visual_tags[1] === me).length; }));
  is(r.every(n => n === 10), 'of the ten closest, the same kind: ' + r.join());
});
check('a photo counts as seen after a second on screen', async d => {
  await open(d); await d.run(() => { SEEN = {}; window.scrollTo(0, 1200); }); await wait(300); await d.run(() => window.scrollTo(0, 0)); await wait(1900);
  const r = await d.run(() => { const at = i => { const c = [...document.querySelectorAll('#grid .card')].find(x => x._postId === i), b = c && c.getBoundingClientRect(); return b && b.top; }; return { seen: Object.keys(SEEN).map(at), first: !!SEEN[WALLS.grid.posts[0].id], h: innerHeight }; });
  is(r.first, 'the first photo does not count'); is(r.seen.every(t => t !== null && t < r.h), 'photos further down count too: ' + r.seen.join());
});
check('the wall stays still when photos arrive', async d => {
  await open(d); await d.run(() => window.scrollTo(0, 700)); await wait(300); const where = () => [...document.querySelectorAll('#grid .card')].slice(0, 40).map(c => c._postId + '@' + Math.round(c.getBoundingClientRect().top)).join(), was = await d.run(where);
  await elsewhere('posts.json', l => { l.push(Object.assign({}, l[0], { id: '2999', added_at: new Date().toISOString() })); }); await d.run(() => refreshLists()); await wait(300);
  is(await d.run(() => !!postById('2999')), 'the photo did not arrive'); is(await d.run(where) === was, 'the wall moved'); await d.run(() => goHome()); await wait(300); is(await d.run(() => WALLS.grid.posts[0].id) === '2999', 'back at the top, the new photo is not first');
});
check('the opening plays at every start, takes about a second and ends at a touch', async d => {
  await open(d); const gone = () => !document.getElementById('opening'), logo = () => document.querySelector('#navLogo svg').style.visibility !== 'hidden';
  for (const at of ['', '#x']) { const t = Date.now(); await d.go(HOME + at + (at ? '' : '?again')); is(await d.run(() => !!document.getElementById('opening')) || Date.now() - t > 1500, 'no opening'); await until(d, gone, null, 4000); is(await d.run(logo), 'no logo in the header'); is(await d.run(() => performance.now()) < 3500, 'it took too long'); }
  await d.go(HOME); const r = await d.run(async () => { const o = document.getElementById('opening'); if (!o) return 'none'; const t = performance.now(); o.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); while (document.getElementById('opening') && performance.now() - t < 2000) await new Promise(f => setTimeout(f, 20)); return performance.now() - t; });
  is(r === 'none' || r < 600, 'after a touch it stayed ' + Math.round(r) + ' ms');
});
check('Web shows no names', async d => {
  await open(d); await d.run(() => { window._said = []; const f = CanvasRenderingContext2D.prototype.fillText; CanvasRenderingContext2D.prototype.fillText = function(t) { window._said.push(t); return f.apply(this, arguments); }; showMap(); }); await until(d, () => MAP && MAP.tiles.length > 100, null, 25000); await wait(900);
  is(!(await d.run(() => window._said)).length, 'written over the photos: ' + (await d.run(() => window._said.join(', '))));
});
check('a photo added here without words waits for the daily job', async d => {
  await open(d); const id = await d.run(async () => { const c = document.createElement('canvas'); c.width = 300; c.height = 400; c.getContext('2d').fillRect(0, 0, 200, 200); const b = await new Promise(f => c.toBlob(f, 'image/jpeg')); await saveBatch([new File([b], 'x.jpg', { type: 'image/jpeg' })], [], [], {}, () => {}); return SEED_POSTS[SEED_POSTS.length - 1].id; });
  await settled(d); const p = (await stored('posts.json')).find(x => x.id === id); is(p && p.needs_tags === true, 'it is not marked'); is((await ask('/_file?path=images/' + id + '.jpg')).status === 200, 'the photo itself is missing'); is(await d.run(() => getWeightedShuffled(getAllPosts())[0].id) === id, 'it is not first in All');
});
check('his own work can be marked', async d => {
  await open(d); await d.run(() => { openLb('2003'); toggleMyWork(); }); await settled(d); is((await stored('posts.json')).find(p => p.id === '2003').purpose === 'My Work', 'not saved'); await d.run(() => { toggleMyWork(); closeLb(); }); await settled(d); is((await stored('posts.json')).find(p => p.id === '2003').purpose === '', 'not taken off');
});
// ---- what earlier notes asked for, one by one
const board = async id => (await stored('boards.json')).find(b => b.id === id);
check('a swipe still files a photo after another device changed the boards', async d => {
  await open(d); await d.run(() => { showSort(); }); await until(d, () => sortQueue.length === 4); await elsewhere('boards.json', l => { l[2].name = 'Posters, renamed there'; }); await d.run(() => refreshLists());
  const r = await d.run(() => { const id = sortQueue[sortIndex].id, to = upTarget.id; sortQuick(); return { id, to }; }); await wait(500); await d.run(() => leaveSort()); await settled(d); is((await board(r.to)).postIds.includes(r.id), 'the photo was not filed'); is((await board('13')).name === 'Posters, renamed there', 'the other change was lost');
});
check('a new board is saved only with a photo in it, and deleting one can be undone', async d => {
  await open(d); await d.run(() => { showBoards(); createBoard('Empty one'); saveNewBoard(); closeNewBoard(); }); is(await d.run(() => !getBoards().some(b => b.name === 'Empty one')), 'an empty board was saved');
  await d.run(() => { createBoard('Full one', ['2003', '2004']); saveNewBoard(); }); await settled(d); is((await stored('boards.json')).some(b => b.name === 'Full one' && b.postIds.length === 2), 'the board was not saved');
  await d.run(() => { openBoardFrom(null, '13', 'boards'); deleteCurrentBoard(); }); is(await d.run(() => document.getElementById('confirmModal').classList.contains('open') && getBoards().some(b => b.id === '13')), 'it did not ask first');
  await d.run(() => document.getElementById('confirmOkBtn').click()); await settled(d); is(!(await board('13')), 'not deleted'); await d.run(() => document.getElementById('undoBtn').click()); await settled(d); is((await board('13')).postIds.length === 16, 'undo did not bring it back');
});
check('a crop keeps the original, and the full photo comes back', async d => {
  await open(d); await d.run(() => { openLb('2070'); recropFromLb(); }); await until(d, () => cropRect && !document.getElementById('cropConfirmBtn').disabled); const was = (await stored('posts.json')).find(p => p.id === '2070');
  await d.run(() => { cropRect = { l: 0.25, t: 0.1, r: 0.75, b: 0.9 }; cropConfirm(); }); await until(d, () => postById('2070').crop && /saved/.test(document.getElementById('toast').textContent), null, 20000); await settled(d);
  const p = (await stored('posts.json')).find(x => x.id === '2070'); is(p.original && Math.abs(p.crop.w - 0.5) < 0.02 && p.rev, 'the crop was not recorded'); is((await ask('/_file?path=originals/2070.jpg')).status === 200, 'the original was not kept');
  await d.run(() => { recropFromLb(); }); await until(d, () => cropRect && !document.getElementById('cropConfirmBtn').disabled); await d.run(() => { cropFull(); cropConfirm(); }); await until(d, () => !postById('2070').crop, null, 20000); await settled(d); is(!(await stored('posts.json')).find(x => x.id === '2070').crop, 'still cropped'); is(was.visual_tags.join() === p.visual_tags.join(), 'tags changed');
});
check('selecting on a board: pin, group, take off, undo', async d => {
  await open(d); await d.run(() => { openBoardFrom(null, '13', 'boards'); startBoardSelect('2100'); boardSel['2101'] = true; pinSelected(); }); await settled(d); is((await board('13')).pins.join() === '2100,2101', 'pins: ' + (await board('13')).pins);
  await d.run(() => { startBoardSelect('2102'); boardSel['2103'] = true; openGroupSheet(null, null); document.getElementById('groupName').value = 'Bold'; saveGroupSheet(); }); await settled(d); is((await board('13')).groups.find(g => g.name === 'Bold').ids.join() === '2102,2103', 'the group is wrong');
  await d.run(() => { startBoardSelect('2104'); removeSelected(); }); await settled(d); is(!(await board('13')).postIds.includes('2104'), 'not taken off'); is(await d.run(() => !!postById('2104')), 'the photo itself is gone'); await d.run(() => document.getElementById('undoBtn').click()); await settled(d); is((await board('13')).postIds.includes('2104'), 'undo did not put it back');
});
check('groups inside groups: a photo in several, a pin inside one, a cover, merging and undo', async d => {
  await open(d); await d.run(() => { openBoardFrom(null, '11', 'boards'); setMembers(['2040'], 'g3', true); setPins({ 2044: 'g2' }, true); }); await settled(d); let b = await board('11'); const g = n => b.groups.find(x => x.id === n);
  is(g('g3').ids.includes('2040') && b.groups.filter(x => x.ids.includes('2040')).length === 2, 'the photo is not in two groups'); is(g('g2').pins.join() === '2044' && !b.pins.includes('2044'), 'the pin is not inside the group');
  await d.run(() => { const undo = keepBoards(['11']); editBoard(x => mergeGroupInto(x, 'g3', 'g1')); offerUndo('Merged', undo); }); await settled(d); b = await board('11'); is(!g('g3') && g('g1').ids.length > 40 && g('g4').parent === 'g1', 'merge: ' + JSON.stringify(b.groups.map(x => [x.id, x.ids.length, x.parent])));
  await d.run(() => document.getElementById('undoBtn').click()); await settled(d); b = await board('11'); is(g('g3') && g('g4').parent === 'g3', 'undo did not split them again');
  await d.run(() => { editBoard(x => { x.cover = '2010'; }); showBoards(); }); is(await d.run(() => boardCover(getBoards()[0]).id) === '2010', 'the chosen cover does not show');
});
check('sorting inside a group offers only what is inside it, down takes out, delete deletes', async d => {
  await open(d); await d.run(() => { sortIn('11', 'g2'); setSortFilter('all'); }); await wait(300); is(await d.run(() => upChoices().map(g => g.id).join()) === 'g3,g4', 'offered: ' + await d.run(() => upChoices().map(g => g.name).join()));
  const a = await d.run(() => sortQueue[sortIndex].id); await d.run(() => sortTake()); await wait(450); const x = await d.run(() => sortQueue[sortIndex].id); await d.run(() => sortDelete()); await wait(450); await d.run(() => leaveSort()); await settled(d);
  const b = await board('11'); is(b.postIds.includes(a) && !b.groups.filter(g => g.id !== 'g1').some(g => g.ids.includes(a)), 'down did not take it out of the group only'); is((await stored('trash.json')).some(t => t.post.id === x) && !(await stored('posts.json')).some(p => p.id === x), 'not deleted');
});
check('archiving a board can hide its photos, and brings both back', async d => {
  await open(d); await d.run(() => { openBoardFrom(null, '14', 'boards'); doArchive('14', getBoards().find(b => b.id === '14').postIds.slice()); }); await settled(d); is((await board('14')).archived && !(await d.run(() => !!postById('2116'))), 'still showing');
  await d.run(() => { bringBack('14'); }); await settled(d); is(!(await board('14')).archived && await d.run(() => !!postById('2116')), 'not back');
});
check('merging two boards, mixed or as a group, and undo', async d => {
  await open(d); await d.run(() => { openBoardFrom(null, '13', 'boards'); mergeBoards('13', '14', true); }); await settled(d); let b = await board('14'); is(!(await board('13')) && b.groups.some(g => g.name === 'Posters' && g.ids.length === 16), 'as a group: ' + JSON.stringify(b.groups));
  await d.run(() => document.getElementById('undoBtn').click()); await settled(d); is((await board('13')).postIds.length === 16 && !((await board('14')).groups || []).length, 'undo did not split them');
});
check('one heart, and Likes shows the newest first', async d => {
  await open(d); await d.run(() => { toggleMark('2005', 'liked'); }); await wait(30); await d.run(() => { toggleMark('2006', 'liked'); [...document.querySelectorAll('#lensPills .lens')].find(b => b.textContent === 'Likes').click(); }); await wait(200); is(await d.run(() => WALLS.grid.posts.map(p => p.id).join()) === '2006,2005', 'Likes shows ' + await d.run(() => WALLS.grid.posts.map(p => p.id).join()));
});
check('photos tied in Connect are saved and come first in More like this', async d => {
  await open(d); await d.run(() => { openLinks(); nextLink(getAllPosts().filter(p => ['2002', '2110', '2003', '2004'].includes(p.id)), ['2002', '2110']); saveLink(false); closeLinks(); return syncLinks(); }); await settled(d); is((await stored('links.json')).length === 1, 'not saved');
  is(await d.run(() => likeRank('2002', getAllPosts())[0].id) === '2110', 'the tied photo is not first');
});
check('dragging a color changes the photos while he drags', async d => {
  await open(d); await d.run(() => { colorsOpen = true; renderColorRow(); renderLensPills(); }); const top = () => (WALLS.grid.posts[0].colors || [])[0]; await d.run(() => pickColor('#4f7d4a', true)); await wait(500); is(await d.run(top) === 'green', 'green: ' + await d.run(top)); await d.run(() => { startLive(); pickColor('#e3c23c'); }); await wait(400); is(await d.run(top) === 'yellow', 'yellow: ' + await d.run(top)); await d.run(() => endLive());
});
check('search finds words, and words linked to them', async d => {
  await open(d); await d.run(() => { activeSearch = 'motorcycle'; renderGrid(); }); await wait(300); const r = await d.run(() => ({ heads: [...document.querySelectorAll('#gridMore .grid-heading')].map(h => h.textContent), n: document.querySelectorAll('#gridMore .card').length })); is(r.heads.some(h => /Linked/.test(h)) && r.n >= 18, JSON.stringify(r));
  is(await d.run(() => { activeSearch = 'leather jacket'; renderGrid(); return WALLS.grid.posts.length; }) === 19, 'two words find the wrong photos');
});
check('images from a web page are left for the job, with the board he chose', async d => {
  await open(d); await d.run(() => { const j = openWeb('Images from a page', '', '14'); webFrom = 'https://example.com/a'; showWeb([{ u: 'https://example.com/1.jpg', a: 'One' }, { u: 'https://example.com/2.jpg', a: '' }], j); webPicks['https://example.com/1.jpg'] = 'One'; return saveWeb(); }); await settled(d);
  const c = (await saves()).find(x => /^inbox\/web-/.test(x.path)); is(c, 'nothing was left in the inbox'); const j = JSON.parse(await (await ask('/_file?path=' + c.path)).text()); is(j.board === '14' && j.picks.length === 1 && j.picks[0].a === 'One' && j.page === 'https://example.com/a', JSON.stringify(j));
});
check('a large set goes to the inbox in one pack', async d => {
  await open(d); await d.run(async () => { const l = []; for (let i = 0; i < 14; i++) { const c = document.createElement('canvas'); c.width = c.height = 80 + i; c.getContext('2d').fillRect(i, 0, 20, 60); l.push(new File([await new Promise(f => c.toBlob(f, 'image/jpeg'))], 'photo ' + i + '.jpg', { type: 'image/jpeg' })); } openUpload(null); await offerBigSet(l); await sendBigSet(); });
  const c = (await saves()).find(x => /^inbox\/batch-/.test(x.path)); is(c && /-14\.zip$/.test(c.path), 'packs: ' + (await saves()).map(x => x.path));
});
check('sharing makes the files, one picture, and one page', async d => {
  await open(d); const r = await d.run(async () => { const b = getBoards().find(x => x.id === '13'), parts = [{ name: '', posts: boardPosts(b).slice(0, 5) }], t = () => {}; return [await photoFiles(parts[0].posts, t), await boardSheet('Posters', parts, t), await boardPage('Posters', parts, t)].map(l => l.length + ' ' + l[0].type + ' ' + (l[0].size > 500)); });
  is(r.join() === '5 image/png true,1 image/jpeg true,1 text/html true' || r.join() === '5 image/jpeg true,1 image/jpeg true,1 text/html true', r.join());
});
check('an opened photo goes into a group, and photos that might fit show on a board', async d => {
  await open(d); await d.run(() => { openBoardFrom(null, '12', 'boards'); }); await wait(300); await d.run(() => { openLb('2085'); openGroupPicker(postById('2085'), openBoardObj()); pickerCtx.selected.g5 = true; boardPickerDone(); closeLb(); }); await settled(d); is((await board('12')).groups[0].ids.includes('2085'), 'not in the group');
  await d.run(() => { getBoards().find(b => b.id === '13').postIds = getBoards().find(b => b.id === '13').postIds.slice(3); openBoardFrom(null, '13', 'boards'); }); is(await d.run(() => suggestPhotosForBoard(openBoardObj()).some(p => p.visual_tags[0] === 'poster')), 'no poster is suggested for Posters');
});
check('duplicates are found and merging keeps the boards of both', async d => {
  await open(d); await d.run(() => { getBoards().find(b => b.id === '14').postIds.push('2011'); mergeDupePosts('2010', '2011'); }); await settled(d); const b = await board('14'), p = await stored('posts.json'); is(b.postIds.includes('2010') && !b.postIds.includes('2011') && !p.some(x => x.id === '2011'), 'the kept photo did not take over the board');
});
check('light and dark, and the logo takes the color he searches', async d => {
  await open(d); await d.run(() => setTheme('dark')); is(await d.run(() => document.documentElement.dataset.theme) === 'dark', 'not dark'); await d.run(() => setTheme('light')); is(await d.run(() => document.documentElement.dataset.theme) !== 'dark', 'still dark'); await d.run(() => pickColor('#3c64a0', true)); await wait(300); is(/^#/.test(await d.run(() => document.documentElement.style.getPropertyValue('--logo'))), 'the logo has no color');
});
check('the search box is not a password field, and no password box sits in the page', async d => {
  await open(d); const r = await d.run(() => ({ s: document.getElementById('searchInput').type, p: [...document.querySelectorAll('input[type=password]')].map(i => i.id) })); is(r.s === 'search' && !r.p.length, JSON.stringify(r));
});
check('a photo opens full size and zooms, and a hold on a board starts picking', async d => {
  await open(d); await d.run(() => { openLb('2100'); openViewer(); }); await wait(300); await d.run(() => { const v = document.getElementById('viewer'); for (let i = 0; i < 12; i++) v.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, clientX: innerWidth / 2, clientY: innerHeight / 2, bubbles: true, cancelable: true })); });
  is(await d.run(() => viewerOpen() && vw.s) > 1.5, 'it does not zoom'); await d.run(() => { closeLb(); openBoardFrom(null, '13', 'boards'); }); await wait(700);
  const at = await d.run(() => { const r = document.querySelector('#boardGrid .card').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }); await d.drag(at, at, 900); await wait(200); is(await d.run(() => selectedIds().length) === 1, 'a hold does not start picking');
});
check('pinned boards sit on Home and open, groups or all together', async d => {
  await open(d); is(await d.run(() => [...document.querySelectorAll('#homeBoards .hb-name')].map(x => x.textContent).join()) === 'Swatches', 'on Home: ' + await d.run(() => document.getElementById('homeBoards').textContent)); await d.run(() => document.querySelector('#homeBoards .hb').click()); await wait(700);
  is(await d.run(() => currentBoardId) === '11', 'it does not open'); const heads = await d.run(() => document.querySelectorAll('#boardGrid .group-head, #boardGrid [class*="group"]').length); await d.run(() => setTogether(true)); await wait(300); is(await d.run(() => document.querySelectorAll('#boardGrid .group-head, #boardGrid [class*="group"]').length) < heads, 'All together still shows groups'); await d.run(() => setTogether(false));
});
check('color also sorts Lately, the list of boards and one board', async d => {
  await open(d); await d.run(() => { [...document.querySelectorAll('#lensPills .lens')].find(b => b.textContent === 'Lately').click(); pickColor('#3c64a0', true); }); await wait(300); is(/blue|white/.test(await d.run(() => WALLS.grid.posts[0].colors.join())), 'Lately: ' + await d.run(() => WALLS.grid.posts[0].colors.join()));
  await d.run(() => { showBoards(); }); await wait(300); is(await d.run(() => boardsNow()[0].name === 'Paintings' || boardsNow()[1].name === 'Paintings'), 'boards: ' + await d.run(() => boardsNow().map(b => b.name).join())); await d.run(() => { openBoardFrom(null, '12', 'boards'); setTogether(true); }); await wait(600); is(await d.run(() => postById(document.querySelector('#boardGrid .card')._postId).visual_tags[1]) === 'shoe', 'a board is not sorted by color'); await d.run(() => setTogether(false));
});
check('Sort offers one board, with a list and a lock, and never zooms', async d => {
  await open(d); await d.run(() => { showSort(); setSortFilter('all'); }); await wait(400); await d.run(() => { toggleUpMenu(); }); is(await d.run(() => document.querySelectorAll('#upMenu [role=menuitemradio]').length) === 5, 'the list does not hold every board'); await d.run(() => { [...document.querySelectorAll('#upMenu [role=menuitemradio]')].find(b => /Paintings/.test(b.textContent)).click(); toggleUpLock(); }); is(await d.run(() => upTarget.name) === 'Paintings', 'the choice does not hold');
  await d.run(() => sortSkip()); await wait(450); is(await d.run(() => upTarget.name) === 'Paintings', 'the lock lets go'); await d.run(() => toggleUpLock()); const t = await d.run(() => ['sortPage', 'sortCard'].map(i => getComputedStyle(document.getElementById(i)).touchAction).join()); is(!/auto/.test(t), 'touch: ' + t);
});
check('nothing jumps while photos load: every shape is known before', async d => {
  await open(d); is(await d.run(() => getAllPosts().every(p => ratioOf(p) > 0 && ratioOf(p) < 6)), 'a shape is missing'); const h = await d.run(() => document.getElementById('grid').offsetHeight); await ask('/_slow?ms=600'); await d.run(() => { _shown = {}; WALLS.grid.key = ''; renderGrid(); }); const a = await d.run(() => document.getElementById('grid').offsetHeight); await wait(2500); const b = await d.run(() => document.getElementById('grid').offsetHeight); await ask('/_slow?ms=0'); is(Math.abs(a - b) < 6, 'the wall grew from ' + a + ' to ' + b + ', was ' + h);
});
check('on a laptop: tabs in the top line, arrow keys, and the mouse sorts', async d => {
  await open(d, { size: { width: 1280, height: 800 } }); await d.run(() => { openLb(WALLS.grid.posts[1].id); }); const a = await d.run(() => currentId); await d.run(() => stepPhoto(1)); await wait(500); is(await d.run(() => currentId) !== a, 'the next photo does not come'); await d.run(() => { closeLb(); showSort(); }); await until(d, () => sortQueue.length === 4 && document.getElementById('sortImg').complete); await wait(300);
  const id = await d.run(() => sortQueue[sortIndex].id), at = await d.run(() => { const r = document.getElementById('sortCard').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }); await d.mouse(at, [at[0] - 300, at[1]]);
  await until(d, i => sortQueue[sortIndex] && sortQueue[sortIndex].id !== i, id, 4000);
});
