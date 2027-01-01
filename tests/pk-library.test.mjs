import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPKLibrary, changeWaitingPool, buildPKChoices, matchPKIndex, restartPKRoom, makeRematchDraw } from '../pk-library.mjs';
import { animeAnswerKeyFor } from '../quiz-answers.mjs';
import { encodePKReview, decodePKReview } from '../pk-library.mjs';
import { buildQuarterCatalog } from '../library-navigation.mjs';
import { buildPresetPools } from '../library-presets.mjs';
import { trackKey } from '../library-tools.mjs';

test('PK review preserves skipped slots and uses the shared option order for each question', () => {
    const playlist = Array.from({ length: 10 }, (_, i) => ({ anime: '题' + i, animeCN: '答案' + i }));
    const choices = playlist.map(song => ['甲', '乙', '丙', song.animeCN]);
    choices[9].reverse();
    const picks = encodePKReview(choices, [
        { questionIndex: 0, selected: '答案0' }, { questionIndex: 2, selected: '乙' },
        { questionIndex: 9, selected: '答案9' }
    ]);
    assert.equal(picks, '4020000001');
    const rows = decodePKReview({ picks, round: 2 }, 2, choices, playlist);
    assert.deepEqual(rows[0], { picked: '答案0', result: 'correct' });
    assert.deepEqual(rows[1], { picked: undefined, result: 'skip' });
    assert.deepEqual(rows[2], { picked: '乙', result: 'wrong' });
    assert.equal(rows[9].result, 'correct');
    assert.ok(decodePKReview({ picks: '0000000000', round: 2 }, 2, choices, playlist).every(r => r.result === 'skip'));
});

test('PK review rejects other rounds and malformed choices', () => {
    for (const review of [null, { round: 1, picks: '1234123412' }, { round: 2, picks: '12' },
        { round: 2, picks: '1234123415' }, { round: 2, picks: 1234123412 }]) {
        assert.equal(decodePKReview(review, 2), null);
    }
});

async function data(file) {
    const bytes = readFileSync(new URL('../' + file, import.meta.url));
    return import('data:text/javascript;base64,' + bytes.toString('base64'));
}
const { SONGS, PK_SONGS } = await data('songs.js');
const { SEASONAL_POOLS } = await data('seasonal-pools.js');
const { HISTORICAL_ANIME_RANKS } = await data('historical-ranks.js');
const { PRESET_SEASON_RANKS } = await data('preset-ranks.js');
const catalog = buildQuarterCatalog(SONGS, SEASONAL_POOLS);
const presets = buildPresetPools(catalog, HISTORICAL_ANIME_RANKS, PRESET_SEASON_RANKS);
const lib = createPKLibrary(PK_SONGS, catalog, presets);
const pick = (songs, n) => songs.slice(-n).reverse();

test('all published PK ranges round-trip in draw order, small ranges cannot silently mix', () => {
    assert.equal(lib.pools.get('preset:beginner').songs.length, 90);
    assert.equal(lib.pools.get('preset:regular').songs.length, 483);
    assert.ok(lib.pools.get('year:2026').songs.length > lib.pools.get('season:2026-10').songs.length);
    for (const pool of lib.pools.values()) {
        const draw = lib.draw(pool, pick);
        if (pool.songs.length < 10) { assert.equal(draw, null); continue; }
        const round = lib.resolve(draw);
        assert.deepEqual(round?.playlist, pick(pool.songs, 10), pool.id);
        assert.equal(new Set(draw.questions).size, 10);
        if (pool.id === 'season:2026-10') assert.ok(round.options.every(s => s.season === '2026-10'));
    }
    assert.ok(Object.values(catalog).flat().every(song => trackKey(song).length <= 512));
});

test('legacy room indices keep their gaps and stale, repeated or foreign questions are rejected', () => {
    const draw = lib.draw(lib.pools.get('legacy'), pick);
    assert.deepEqual(lib.resolve({ questions: draw.questions }).playlist, draw.questions.map(i => PK_SONGS[i]));
    draw.questions[1] = 1;
    assert.equal(lib.resolve(draw), null);
    const current = lib.draw(lib.pools.get('season:2026-10'), pick);
    assert.equal(lib.resolve({ ...current, pool: 'season:2026-07' }), null);
    current.questions[0] = current.questions[1];
    assert.equal(lib.resolve(current), null);
    current.questions[0] = 'missing';
    assert.equal(lib.resolve(current), null);
});

test('personal pools send only ten public track keys and use the official recordings', () => {
    const copies = presets.beginner.map(song => ({ ...song, itunesPreviewUrl: 'local-only', bangumiIndexId: 'private' }));
    const current = lib.current([...copies, { title: 'not published' }]);
    assert.equal(current.excluded, 1);
    const draw = lib.draw(current, pick);
    assert.equal(draw.questions.length, 10);
    assert.doesNotMatch(JSON.stringify(draw), /private|local-only|not published/);
    assert.deepEqual(lib.resolve(draw).playlist, pick(presets.beginner, 10));
});

test('only the waiting host can switch pools, even if a guest has joined concurrently', () => {
    const room = { host: 'a', guest: 'b', status: 'waiting', scores: { a: 0, b: 0 } };
    const draw = lib.draw(lib.pools.get('preset:regular'), pick);
    assert.equal(changeWaitingPool(room, 'b', draw), undefined);
    assert.equal(changeWaitingPool({ ...room, status: 'playing' }, 'a', draw), undefined);
    assert.deepEqual(changeWaitingPool(room, 'a', draw), { ...room, ...draw });
});

test('same room gives both players the same four ordered, distinct choices in every question', () => {
    for (const pool of [lib.pools.get('season:2026-10'), lib.pools.get('all'), lib.pools.get('legacy'), lib.current(presets.regular)]) {
        const draw = lib.draw(pool, pick);
        const host = lib.resolve(draw);
        const guest = lib.resolve(JSON.parse(JSON.stringify(draw)));
        const choices = buildPKChoices(host, '8365');
        assert.deepEqual(choices, buildPKChoices(guest, '8365'));
        assert.notDeepEqual(choices, buildPKChoices(guest, '4107'));
        const key = animeAnswerKeyFor(host.options);
        choices.forEach((row, i) => {
            assert.equal(row.length, 4);
            assert.ok(row.every(Boolean));
            assert.equal(new Set(row.map(key)).size, 4);
            assert.ok(row.includes(host.playlist[i].animeCN || host.playlist[i].anime));
        });
    }
});

test('Bangumi room imports match subject IDs only and deduplicate overlapping quarters', () => {
    const subjects = JSON.parse(readFileSync(new URL('../index_75323.json', import.meta.url))).items;
    const all = Object.values(catalog).flat();
    const result = matchPKIndex([...subjects, subjects[0]], all);
    assert.equal(result.matched + result.missing, new Set(subjects.map(item => item.id)).size);
    assert.ok(result.songs.length >= 10);
    assert.ok(result.songs.every(s => ['OP','ED'].includes(s.type) && subjects.some(item => item.id === s.bangumiId)));
    assert.equal(lib.current([...result.songs, ...result.songs]).songs.length, result.songs.length);
    assert.equal(matchPKIndex([{ id: 999999999, name_cn: all[0].animeCN }], all).matched, 0);
});

test('two drafts with equal counts can replace each other without leaking source lists', () => {
    const first = lib.draw(lib.current(presets.regular.slice(0, 20)), pick);
    const next = lib.draw(lib.current(presets.regular.slice(20, 40)), pick);
    const room = { host: 'a', status: 'waiting', ...first };
    assert.equal(first.pool, next.pool);
    const changed = changeWaitingPool(room, 'a', next);
    assert.notDeepEqual(changed.questions, room.questions);
    assert.deepEqual(lib.resolve(changed).playlist, pick(presets.regular.slice(20, 40), 10));
});

test('rematch requires both finished players to opt in, and commits only once per round', () => {
    const pool = lib.pools.get('legacy');
    const room = { ...lib.draw(pool, pick), status: 'playing', host: 'a', guest: 'b', timestamp: 100,
        scores: { a: 50, b: 11 }, finished: { a: true, b: true }, rematch: { a: true, b: true } };
    const draw = makeRematchDraw(lib, pool, lib.resolve(room), pick);
    assert.equal(restartPKRoom(room, 'b', 1, draw), undefined);
    assert.equal(restartPKRoom({ ...room, finished: { a: true } }, 'a', 1, draw), undefined);
    assert.equal(restartPKRoom({ ...room, rematch: { b: true } }, 'a', 1, draw), undefined);
    assert.equal(restartPKRoom(room, 'a', 1, { ...draw, pool: 'all' }), undefined);
    const next = restartPKRoom(room, 'a', 1, draw);
    assert.deepEqual(next, { ...room, ...draw, round: 2, finished: null, rematch: null, scores: { a: 0, b: 0 } });
    assert.equal(restartPKRoom({ ...room, round: 2 }, 'a', 1, draw), undefined);
});

test('rematch keeps a custom pool, uses unseen songs first and avoids consecutive repeats', () => {
    for (const size of [10, 11, 19, 20, 30]) {
        const pool = lib.current(presets.beginner.slice(0, size));
        const first = lib.resolve(lib.draw(pool, pick));
        const next = lib.resolve(makeRematchDraw(lib, pool, first, pick));
        assert.equal(next.count, size);
        assert.equal(next.playlist.length, 10);
        assert.ok(next.playlist.every(song => pool.songs.includes(song)));
        assert.notEqual(next.playlist[0], first.playlist.at(-1));
        assert.equal(next.playlist.filter(song => first.playlist.includes(song)).length, Math.max(0, 20 - size));
    }
});
