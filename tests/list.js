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
  is(await d.run(() => !Object.keys(localStorage).some(k => /^m2_unsaved/.test(k))), 'still thinks something is unsaved');
});
check('the trash empties itself after seven days, in one save', async d => {
  await open(d); await settled(d); await wait(800); const t = await stored('trash.json'); is(t.length === 3, t.length + ' left in the trash');
  const c = await saves(); is(c.filter(x => x.verb === 'TREE').length === 1 && !c.some(x => x.verb === 'DELETE'), 'saves: ' + c.map(x => x.verb + ' ' + x.path).join(', '));
  is((await ask('/_file?path=images/' + t[0].post.id + '.jpg')).status === 200, 'a photo still in the trash lost its picture');
});
check('a wiped list is never saved over a full one', async d => {
  await open(d); await settled(d); const r = await d.run(() => { SEED_POSTS = SEED_POSTS.slice(0, 20); return save('posts.json'); }); is(!r.ok && /^Not saved/.test(r.reason), 'it was saved'); is(await d.run(() => SEED_POSTS.length) > 100, 'the photos did not come back on screen'); is((await stored('posts.json')).length > 100, 'the stored list shrank');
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
// ---- saving, when things go wrong
const photo = async id => (await stored('posts.json')).find(p => p.id === id), gone = async id => (await stored('trash.json')).some(t => t.post.id === id && !t.gone), ready = d => until(d, () => typeof loaded !== 'undefined' && Object.keys(LISTS).every(loaded), null, 25000);
const make = d => d.run(async () => { const c = document.createElement('canvas'); c.width = 300; c.height = 400; c.getContext('2d').fillRect(0, 0, 200, 200); const b = await new Promise(f => c.toBlob(f, 'image/jpeg')); window._file = new File([b], 'x.jpg', { type: 'image/jpeg' }); return true; });
check('two tabs each keep what they could not save', async d => {
  await open(d); await settled(d); await d.tab(); await d.go(HOME); await ready(d); await settled(d); await ask('/_fail?n=99');
  await d.run(() => { const p = SEED_POSTS.find(p => p.id === '2005'); p.liked = Date.now(); return syncPostsToGitHub(); }); await d.use(0); await d.run(() => { getBoards().find(b => b.id === '13').postIds.push('2001'); return saveBoards(getBoards()); });
  is(await d.run(() => Object.keys(localStorage).filter(k => /^m2_unsaved/.test(k)).length) === 2, 'not a record for each tab'); await d.tab(); for (const i of [0, 0]) { await d.use(i); await d.close(); } await ask('/_fail?n=0'); await d.go(HOME); await ready(d); await settled(d);
  is((await board('13')).postIds.includes('2001') && (await photo('2005')).liked, 'lost: ' + JSON.stringify([(await board('13')).postIds.includes('2001'), (await photo('2005')).liked]));
});
check('a tab that is open keeps its own changes, another one does not send an older version of them', async d => {
  await open(d); await settled(d); await ask('/_fail?n=1'); const note = t => d.run(t => { SEED_POSTS.find(p => p.id === '2010').notes = t; return syncPostsToGitHub(); }, t); await note('first'); await d.tab(); await d.go(HOME); await ready(d); await d.use(0); await note('second, much better'); await settled(d);
  await d.use(1); await d.run(() => { SEED_POSTS.find(p => p.id === '2011').notes = 'x'; return syncPostsToGitHub(); }); await settled(d); is((await photo('2010')).notes === 'second, much better', 'the note is now: ' + (await photo('2010')).notes); await d.close();
});
for (const how of ['Moody is closed', 'Moody stays open']) check('a save that arrived without an answer does not undo what came after it, when ' + how, async d => {
  await open(d); await settled(d); await ask('/_lose?n=1'); d.run(() => { createBoard('Trip', ['2003']); saveNewBoard(); }); for (let i = 0; i < 60 && !(await stored('boards.json')).some(b => b.name === 'Trip'); i++) await wait(80); await wait(300);
  await elsewhere('boards.json', l => { const b = l.find(b => b.name === 'Trip'); b.name = 'Trip 2027'; b.postIds = ['2040', '2041']; }); if (how === 'Moody is closed') { await open(d, { keep: true }); await ready(d); } else await d.run(() => pinBoard('12')); await settled(d);
  const b = (await stored('boards.json')).filter(b => /Trip/.test(b.name)); is(b.length === 1 && b[0].name === 'Trip 2027' && b[0].postIds.join() === '2040,2041', JSON.stringify(b));
});
check('after a refused save the next change goes through, and nothing is missing after a restart', async d => {
  await open(d); await settled(d); await d.run(() => { SEED_POSTS = SEED_POSTS.slice(0, 20); return save('posts.json'); }); const n = (await stored('posts.json')).length; await open(d, { keep: true }); is(await d.run(() => SEED_POSTS.length) === n, 'photos are missing on screen');
  await d.run(() => { toggleMark('2005', 'liked'); }); await wait(2000); await settled(d); is((await photo('2005')).liked, 'the heart was not saved');
});
check('a photo deleted while the trash empties itself stays in Recently Deleted', async d => {
  await d.fresh(); await d.go(HOME + 'icon-180.png'); await d.run(() => localStorage.setItem('lb_gh_token', 'test-key')); await ask('/_fail?n=2'); await d.go(HOME); await until(d, () => typeof loaded !== 'undefined' && loaded('posts.json') && loaded('trash.json') && loaded('boards.json')); await d.run(() => trashPost('2003')); await wait(500); await d.run(() => catchUp()); await settled(d);
  is(!(await photo('2003')) && await gone('2003'), 'the photo is in neither list'); is((await stored('trash.json')).length === 4, 'the old ones are still there');
});
check('the first start after 2.8 keeps what he does before the lists are in', async d => {
  const old = {}; for (const n of ['posts', 'boards', 'trash']) old[n] = await stored(n + '.json'); await d.fresh(); await d.go(HOME + 'icon-180.png');
  await d.run(o => { localStorage.setItem('lb_gh_token', 'test-key'); for (const n in o) localStorage.setItem('m2_' + n + '_cache', JSON.stringify(o[n])); localStorage.setItem('m2_links_cache', JSON.stringify([{ id: 'l1', at: 1, shown: ['2001', '2002'], picked: ['2001', '2002'], pending: true }])); localStorage.setItem('m2_notes_cache', JSON.stringify([{ id: 'n1', at: 'x', page: 'home', text: 'A made-up note \u00e9', pending: true }])); }, old);
  await ask('/_slow?ms=1500'); await d.go(HOME); await until(d, () => typeof loaded !== 'undefined' && SEED_POSTS.length > 100); is(!(await d.run(() => loaded('posts.json'))), 'too fast to tell'); await d.run(() => { toggleMark('2005', 'liked'); saveMarks(); getBoards().find(b => b.id === '13').postIds.push('2006'); saveBoards(getBoards()); trashPost('2020'); }); await ask('/_slow?ms=0'); await ready(d); await settled(d); await wait(500); await settled(d);
  is((await photo('2005')).liked && (await board('13')).postIds.includes('2006') && await gone('2020') && !(await photo('2020')), 'something he did is gone'); is((await stored('links.json')).length === 1 && !(await stored('links.json'))[0].pending, 'the Connect round was not sent'); is((await stored('notes.json'))[0].text === 'A made-up note \u00e9', 'the note was not sent'); await until(d, () => !Object.keys(localStorage).some(k => /_cache$/.test(k)));
});
check('what failed goes along with the next save, and a heart in Sort goes out when he leaves', async d => {
  await open(d); await settled(d); await d.run(() => syncUse()); await settled(d); await ask('/_fail?n=1'); await d.run(() => { SEED_POSTS.find(p => p.id === '2005').name = 'A new name'; return syncPostsToGitHub(); }); await d.run(() => pinBoard('13')); await settled(d); is((await photo('2005')).name === 'A new name', 'the name was not tried again');
  await d.run(() => { showSort(); setSortFilter('all'); }); await wait(400); await d.run(() => sortQuick()); await wait(1600); await settled(d); const id = await d.run(() => { const p = sortQueue[sortIndex]; markSort('liked'); return p.id; }); await wait(300); await d.hide(true); await wait(1200); is((await photo(id)).liked, 'the heart waits for the ten seconds'); await d.hide(false);
});
check('Moody tries again by itself, but not with a key that does not work', async d => {
  await open(d); await settled(d); await ask('/_fail?n=1'); await d.run(() => { const f = window.setTimeout; window.setTimeout = (fn, ms, ...a) => f(fn, ms >= 30000 && ms < 6e5 ? 900 : ms, ...a); SEED_POSTS.find(p => p.id === '2005').name = 'Again'; syncPostsToGitHub().then(r => { if (!r.ok) notSynced(r.reason); }); }); await until(d, () => /saved now/.test(document.getElementById('toast').textContent)); is((await photo('2005')).name === 'Again', 'not saved');
  await d.run(() => localStorage.setItem('lb_gh_token', 'dead')); await log(true); await d.run(() => { SEED_POSTS.find(p => p.id === '2005').name = 'Dead'; syncPostsToGitHub().then(r => { if (!r.ok) notSynced(r.reason); }); }); await wait(4000); const n = (await log()).filter(x => x.m === 'PUT').length; is(n === 1, n + ' tries with a dead key'); is(/no longer accepts/.test(await d.run(() => document.getElementById('toast').textContent)), 'he is not told why');
});
check('a photo that is alive keeps its picture, whatever the trash says', async d => {
  const p = (await stored('posts.json'))[5]; await elsewhere('trash.json', t => { t.push({ post: p, boardIds: [], deletedAt: Date.now() - 9 * 864e5 }); }); await ask('/_deaf?n=1&path=data/posts.json'); await d.fresh(); await d.go(HOME + 'icon-180.png'); await d.run(() => localStorage.setItem('lb_gh_token', 'test-key')); await d.go(HOME); await ready(d); await settled(d); await wait(600); await settled(d);
  is((await photo(p.id)) && (await ask('/_file?path=images/' + p.id + '.jpg')).status === 200, 'its picture is gone'); is((await stored('trash.json')).length === 3, 'the trash did not empty');
});
check('a list that did not load is asked for again while Moody is open', async d => {
  await ask('/_deaf?n=2&path=data/posts.json'); await d.fresh(); await d.go(HOME + 'icon-180.png'); await d.run(() => localStorage.setItem('lb_gh_token', 'test-key')); await d.go(HOME); await d.run(() => { const f = window.setTimeout; window.setTimeout = (fn, ms, ...a) => f(fn, ms >= 30000 && ms < 6e5 ? 900 : ms, ...a); }); await until(d, () => document.querySelectorAll('#grid .card:not(.bone)').length > 10, null, 20000);
});
check('a number is never used twice, and the one left behind does not show', async d => {
  await open(d); await settled(d); await make(d); const last = await d.run(() => Math.max(...SEED_POSTS.map(p => +p.id), ...TRASH.map(t => +t.post.id))); await d.run(() => saveBatch([_file], [], [], {}, () => {}).then(() => null)); const a = await d.run(() => SEED_POSTS[SEED_POSTS.length - 1].id); is(+a === last + 1, 'it got number ' + a + ' after ' + last);
  await d.run(async a => { await trashPost(a); await deleteForeverFromTrash(a); }, a); await settled(d); await wait(500); await settled(d); is((await ask('/_file?path=images/' + a + '.jpg')).status === 404, 'its file is still there'); await d.run(() => showDeleted()); is(await d.run(() => document.querySelectorAll('#deletedGrid img').length) === 3, 'an empty place shows in Recently Deleted');
  await d.run(() => saveBatch([_file], [], [], {}, () => {}).then(() => null)); const b = await d.run(() => SEED_POSTS[SEED_POSTS.length - 1].id); is(+b === +a + 1, 'the next one got ' + b + ' after ' + a); await settled(d); await open(d, { keep: true }); await settled(d); is(!(await stored('trash.json')).some(t => t.gone), 'the number is still kept');
});
check('files that were still to go, go at the next start', async d => {
  await open(d); await settled(d); await d.run(() => { clearFiles = async () => {}; const id = TRASH[0].post.id; window._id = id; return deleteForeverFromTrash(id); }); const id = await d.run(() => _id); await settled(d); is((await ask('/_file?path=images/' + id + '.jpg')).status === 200, 'too fast to tell'); await open(d, { keep: true }); await wait(1500); await settled(d); is((await ask('/_file?path=images/' + id + '.jpg')).status === 404 && (await ask('/_file?path=thumbs/' + id + '.jpg')).status === 404, 'they are still there'); is(await d.run(() => !localStorage.getItem('m2_gone')), 'it still thinks they are');
});
check('a device without room says so and does not break', async d => {
  await open(d); await settled(d); await d.run(() => { let s = 'x'.repeat(1 << 20), i = 0; while (s.length) { try { localStorage.setItem('fill' + i++, s); } catch (e) { s = s.slice(0, s.length >> 1); } } }); await ask('/_fail?n=99'); await d.run(() => { getBoards().find(b => b.id === '13').postIds.push('2001'); return saveBoards(getBoards()).then(r => { if (!r.ok) notSynced(r.reason); }); });
  is(/^Not saved yet.*no room/.test(await d.run(() => document.getElementById('toast').textContent)), 'he reads: ' + await d.run(() => document.getElementById('toast').textContent)); await ask('/_fail?n=0'); await d.run(() => { showSort(); setSortFilter('all'); }); await wait(300); const id = await d.run(() => sortQueue[sortIndex].id); await d.run(() => sortQuick()); await wait(500); is(await d.run(() => sortQueue[sortIndex].id) !== id, 'Sort is stuck');
  await d.run(() => { leaveSort(); openLb('2010'); }); is(await d.run(() => document.getElementById('lb').classList.contains('open')), 'photos do not open'); await settled(d); is((await board('13')).postIds.includes('2001'), 'the change did not go out later');
});
check('disconnecting says what would be lost', async d => {
  await open(d); await settled(d); await ask('/_fail?n=99'); await d.run(() => { toggleMark('2005', 'liked'); saveMarks(); return trashPost('2020'); }); await d.run(() => { openSettings(); document.querySelector('#ghTokenStatus .clear-link').click(); }); await wait(200); const t = await d.run(() => document.getElementById('askSub').textContent); is(/2 photos and 2 boards are not on GitHub yet/.test(t) || /2 photos and 1 board are not on GitHub yet/.test(t), 'he reads: ' + t); await d.run(() => askNo());
});
check('a change taken back on another device comes in', async d => {
  await open(d); await settled(d); const was = JSON.stringify(await stored('posts.json')); await d.run(() => { toggleMark('2005', 'liked'); }); await wait(2000); await settled(d); await ask('/_file?path=data/posts.json', { method: 'PUT', body: was }); await d.run(() => { for (const k in _past) _past[k] -= 61000; return refreshLists(); }); is(await d.run(() => !SEED_POSTS.find(p => p.id === '2005').liked), 'the heart is still there');
});
check('photos added on a board are on it, even when that save has to wait', async d => {
  await open(d); await settled(d); await make(d); await d.run(async () => { openBoardFrom(null, '13', 'boards'); openUpload('13'); pendingFiles = [_file]; pendingMeta = [await readFileMeta(_file)]; scrapedData = [null]; const f = window.fetch; let n = 0; window.fetch = function(u, o) { return o && o.method === 'PUT' && /data\/posts\.json/.test(u) && n++ < 1 ? Promise.reject(new TypeError('Load failed')) : f.apply(this, arguments); }; await saveUpload(); });
  const id = await d.run(() => SEED_POSTS[SEED_POSTS.length - 1].id); await d.run(() => catchUp()); await settled(d); is((await photo(id)) && (await board('13')).postIds.includes(id), 'it is not on the board'); is(await d.run(() => !document.getElementById('uploadStatus').textContent.includes('.json')), 'he reads a file name');
});
check('a deleted board leaves the list at once, and archiving hides board and photos in one go', async d => {
  await open(d); await settled(d); await d.run(() => { showBoards(); openBoardFrom(null, '13', 'boards'); deleteCurrentBoard(); document.getElementById('confirmOkBtn').click(); }); is(await d.run(() => ![...document.querySelectorAll('#boardsGrid .board-name')].some(x => x.textContent === 'Posters')), 'its card is still there'); await settled(d);
  await ask('/_fail?n=99'); await d.run(() => { openBoardFrom(null, '14', 'boards'); doArchive('14', getBoards().find(b => b.id === '14').postIds.slice()); }); await wait(300); await ask('/_fail?n=0'); await open(d, { keep: true }); await ready(d); await settled(d); is((await board('14')).archived && (await photo('2116')).archived, 'only half of it was kept');
});
check('what an earlier visit could not send does not undo newer work from another device', async d => {
  await open(d); await settled(d); await ask('/_fail?n=99'); await d.run(() => { const p = SEED_POSTS.find(p => p.id === '2010'); p.notes = 'Monday, here'; p.name = 'Only here'; syncPostsToGitHub(); BOARDS = BOARDS.filter(b => b.id !== '14'); return saveBoards(getBoards().filter(b => b.id !== '13')); }); await d.go(HOME + 'icon-180.png'); await ask('/_fail?n=0');
  await elsewhere('posts.json', l => { l.find(p => p.id === '2010').notes = 'Tuesday, there'; }); await elsewhere('boards.json', l => { const b = l.find(b => b.id === '13'); b.name = 'Posters for the show'; b.postIds.push('2040'); }); await d.go(HOME); await ready(d); await settled(d); const p = await photo('2010');
  is(p.notes === 'Tuesday, there', 'the note is: ' + p.notes); is(p.name === 'Only here', 'what nobody else changed is lost'); is((await board('13')) && (await board('13')).postIds.includes('2040'), 'a board someone worked on since is gone'); is(!(await board('14')), 'a board nobody touched came back');
});
check('an old heart does not bring back a photo deleted since', async d => {
  await open(d); await settled(d); await ask('/_fail?n=99'); await d.run(() => { toggleMark('2005', 'liked'); saveMarks(); }); await wait(300); await d.go(HOME + 'icon-180.png'); await ask('/_fail?n=0'); const p = await photo('2005');
  await elsewhere('posts.json', l => { l.splice(l.findIndex(x => x.id === '2005'), 1); }); await elsewhere('trash.json', t => { t.push({ post: p, boardIds: ['11'], deletedAt: Date.now() }); }); await d.go(HOME); await ready(d); await settled(d); is(!(await photo('2005')) && await gone('2005'), 'it is back on the wall');
});
check('Moody goes on when the storage of the phone never answers', async d => {
  await d.fresh(); await d.go(HOME + 'icon-180.png'); await d.run(() => localStorage.setItem('lb_gh_token', 'test-key')); await d.go(HOME); await ready(d); await d.run(() => { CacheStorage.prototype.open = () => new Promise(() => {}); }); await elsewhere('posts.json', l => { l.find(p => p.id === '2011').notes = 'there'; });
  await d.run(() => { refreshLists(); SEED_POSTS.find(p => p.id === '2010').notes = 'here'; syncPostsToGitHub(); }); await wait(9000); await settled(d); is((await photo('2010')).notes === 'here' && await d.run(() => SEED_POSTS.find(p => p.id === '2011').notes) === 'there', 'saving hangs');
});
check('nothing private is written again after disconnecting', async d => {
  await open(d); await settled(d); await ask('/_fail?n=99'); await d.run(() => { SEED_POSTS.find(p => p.id === '2010').notes = 'x'; syncPostsToGitHub(); toggleMark('2005', 'liked'); }); await wait(300); await d.run(() => { localStorage.removeItem('lb_gh_token'); forgetDevice(); saveMarks(); remember('posts.json'); return true; }); await wait(2500); is(await d.run(() => !Object.keys(localStorage).some(k => /^m2_unsaved/.test(k))), 'a record is back');
});
// ---- the wall
const wall = () => [...document.querySelectorAll('#grid .card')].slice(0, 40).map(c => c._postId + '@' + Math.round(c.getBoundingClientRect().top)).join();
const arrive = n => elsewhere('posts.json', l => { for (let i = 0; i < n; i++) l.push(Object.assign({}, l[i], { id: String(2990 + i), added_at: new Date().toISOString() })); });
check('after the opening the wall never moves by itself, and a tap on the message brings the new photos', async d => {
  await open(d); await settled(d); await arrive(3); await ask('/_slow?ms=1500'); await d.go(HOME); await until(d, () => !document.getElementById('opening') && document.querySelectorAll('#grid .card:not(.bone)').length > 5); const was = await d.run(wall); await until(d, () => !!postById('2990')); await ask('/_slow?ms=0'); await wait(300); is(await d.run(wall) === was, 'the wall moved');
  is(/^3 new photos are in\. Tap/.test(await d.run(() => document.getElementById('toast').textContent)), 'he reads: ' + await d.run(() => document.getElementById('toast').textContent)); is(await d.run(() => document.getElementById('tabSort').textContent) === 'Sort 7', 'the count in Sort is old'); await d.run(() => document.getElementById('toast').click()); await wait(300); is(await d.run(() => WALLS.grid.posts.slice(0, 3).every(p => +p.id >= 2990)), 'they are not on top');
});
check('back from another app: one look at GitHub, one message, the wall holds', async d => {
  await open(d); await settled(d); await d.run(() => window.scrollTo(0, 0)); await d.hide(true); await arrive(1); await elsewhere('posts.json', l => { l.splice(l.findIndex(p => p.id === '2126'), 1); }); await d.run(() => { _inboxAt = _lookedAt = 0; }); await wait(300); await log(true); const was = await d.run(wall); await d.hide(false); await d.run(() => { window.dispatchEvent(new Event('focus')); }); await until(d, () => !!postById('2990')); await wait(600);
  is(await d.run(wall) === was, 'the wall moved'); const n = (await log()).filter(x => x.path === '/contents/data').length; is(n === 1, n + ' looks'); is(/^1 new photo is in\. Tap to see it/.test(await d.run(() => document.getElementById('toast').textContent)), 'he reads: ' + await d.run(() => document.getElementById('toast').textContent)); is(await d.run(() => { const c = [...document.querySelectorAll('#grid .card')].find(c => c._postId === '2126'); return !c || getComputedStyle(c).visibility === 'hidden'; }), 'a photo that is gone still shows');
});
check('All fills its first places even when everything was seen today', async d => {
  await open(d); const r = await d.run(() => { const t = dayOf(Date.now()); getAllPosts().forEach(p => { SEEN[p.id] = t; }); const on = boardsOf(), out = []; for (let i = 0; i < 20; i++) { const l = allMix(getAllPosts()), c = {}; l.slice(0, 20).forEach(p => (on[p.id] || []).forEach(b => { c[b] = (c[b] || 0) + 1; })); out.push([Math.max(...Object.values(c)), new Set(l).size]); } return { most: Math.max(...out.map(x => x[0])), all: out.every(x => x[1] === getAllPosts().length) }; }); is(r.most <= 6 && r.all, JSON.stringify(r));
});
check('the crop screen and questions can be read, light and dark', async d => {
  await open(d); const lum = c => { const v = c.match(/[\d.]+/g).slice(0, 3).map(x => { x /= 255; return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; }, far = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  for (const t of ['light', 'dark']) { const r = await d.run(t => { setTheme(t); const s = i => getComputedStyle(typeof i === 'string' ? document.querySelector(i) : i); document.getElementById('ghTokenStatus').classList.add('is-saved'); return { full: s('#cropFullBtn').color, ok: [s('#cropConfirmBtn').color, s('#cropConfirmBtn').backgroundColor], ask: [s('#confirmMsg').color, s('.confirm-box').backgroundColor], saved: [s('#ghTokenStatus').color, s('#settingsModal .modal').backgroundColor] }; }, t);
    is(far(r.full, 'rgb(17,17,17)') > 7, t + ': Full photo is ' + r.full); for (const k of ['ok', 'ask', 'saved']) is(far(r[k][0], r[k][1]) >= 4.5, t + ' ' + k + ': ' + r[k].join(' on ')); }
});
