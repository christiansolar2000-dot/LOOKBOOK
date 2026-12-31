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
  await d.run(() => sortUndo()); await until(d, i => SEED_POSTS.some(p => p.id === i), third); await wait(300);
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
  await d.run(() => checkInbox()); await until(d, () => SEED_POSTS.some(p => p.id === '2999'));
});
