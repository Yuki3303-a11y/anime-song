import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPKLibrary, changeWaitingPool } from '../pk-library.mjs';
import { buildQuarterCatalog } from '../library-navigation.mjs';
import { buildPresetPools } from '../library-presets.mjs';
import { trackKey } from '../library-tools.mjs';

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
