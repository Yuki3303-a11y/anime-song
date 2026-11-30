import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const source = app.slice(app.indexOf('function setBangumiDetailLink('), app.indexOf('let detailReturnFocus'));
const first = { anime: '葬送的芙莉莲', anilistId: 154587, bangumiId: 400602 };
const second = { anime: '葬送的芙莉莲 第二季', anilistId: 182255, bangumiId: 515759 };
function linkFor(song, resolved) {
    const ctx = { builtinSongs: [first, second], animeLabel: s => s.animeCN || s.anime };
    vm.runInNewContext(source, ctx);
    const link = { id: 'bangumiLink', setAttribute() {} };
    ctx.setBangumiDetailLink(link, song, resolved);
    return link;
}

test('detail links prefer the catalog season ID immediately and after a conflicting lookup', () => {
    assert.equal(linkFor(first).href, 'https://bgm.tv/subject/400602');
    assert.equal(linkFor(second, 400602).href, 'https://bgm.tv/subject/515759');
    assert.equal(linkFor({ anime: 'Sousou no Frieren', anilistId: 154587 }).href, 'https://bgm.tv/subject/400602');
});

test('unknown shows open the website anime search until an exact match is available', () => {
    const song = { anime: 'Fate/stay night', animeCN: '未知番剧 / 特别篇' };
    const url = new URL(linkFor(song).href);
    assert.equal(url.origin, 'https://bgm.tv');
    assert.equal(url.pathname, '/subject_search/' + encodeURIComponent(song.animeCN));
    assert.equal(url.searchParams.get('cat'), '2');
    assert.match(linkFor(song).textContent, /搜索/);
    assert.equal(linkFor(song, 123).href, 'https://bgm.tv/subject/123');
});
