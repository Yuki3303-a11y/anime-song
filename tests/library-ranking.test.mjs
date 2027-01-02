import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRankCatalog, rankCatalog, refineCatalog, rankedSongs } from '../library-ranking.mjs';
import { parsePersonalBackup } from '../personal-backup.mjs';
import { stats } from '../bangumi-stats.mjs';
import { buildQuarterCatalog } from '../library-navigation.mjs';
import { createPKLibrary } from '../pk-library.mjs';

const read = (file) =>
    import(
        'data:text/javascript;base64,' + readFileSync(new URL('../' + file, import.meta.url)).toString('base64')
    );
const { SONGS, PK_SONGS } = await read('songs.js');
const { SEASONAL_POOLS } = await read('seasonal-pools.js');
const quarters = buildQuarterCatalog(SONGS, SEASONAL_POOLS);
const catalog = createRankCatalog(Object.values(quarters).flat(), [], []);
const all = {
    preset: -1,
    source: [0],
    months: [0],
    start: '1900',
    end: '2100',
    method: 0,
    scope: 0,
    n: 10,
    tracks: 0,
    seq: 0,
    added: [],
    excluded: [],
};
const top = (options, rows = catalog) => rankCatalog(rows, { ...all, ...options }).base;

test('published works each have a unique Bangumi subject, with real counts and scores', () => {
    assert.equal(Object.keys(stats).length, catalog.length);
    assert.equal(new Set(catalog.map((a) => a.subject)).size, catalog.length);
    assert.ok(catalog.every((a) => a.subject > 0 && a.heat > 0 && a.votes > 0 && a.score > 0 && a.score <= 10));
    assert.equal(stats[552][0], 3128);
    assert.equal(stats[180136][0], 511177);
    assert.equal(stats[9253][0], 10380);
    assert.equal(top({})[0].heat, Math.max(...catalog.map((a) => a.heat)));
    assert.equal(top({ method: 1 })[0].score, Math.max(...catalog.map((a) => a.score)));
});

test('year and quarter cutoffs count works. Ties use votes. Unrated shows stay available manually', () => {
    const rows = catalog.slice(0, 4).map((entry, i) => ({
        ...entry,
        score: [7, 8, 8, 0][i],
        votes: [80, 40, 50, 0][i],
        heat: 100 - i,
        year: i < 2 ? '2024' : '2025',
        k: ['2024-01', '2024-04', '2025-01', '2025-01'][i],
    }));
    assert.deepEqual(
        top({ scope: 1, n: 1 }, rows).map((a) => a.id),
        [rows[2].id, rows[0].id],
    );
    assert.equal(top({ scope: 2, n: 1 }, rows).length, 3);
    assert.deepEqual(
        top({ method: 1 }, rows).map((a) => a.id),
        [rows[2].id, rows[1].id, rows[0].id],
    );
    assert.equal(top({ method: 2 }, rows).length, 4);
});

test('manual overrides are stable across rankings, no backfill or duplicate songs. PK uses same shared tracks', () => {
    const base = top({}),
        extra = top({ n: 12 })[11];
    const config = { ...all, added: [extra.id, base[0].id], excluded: [base[1].id] };
    const result = refineCatalog(catalog, base, config);
    assert.equal(result.rows.length, 10);
    assert.ok(!result.rows.some((a) => a.id === base[1].id));
    const changed = rankedSongs(catalog, { ...config, method: 1, tracks: 1, seq: 1 });
    assert.ok(changed.length && changed.every((s) => s.type === 'OP'));
    const pk = createPKLibrary(PK_SONGS, quarters, { beginner: [], regular: [], expert: [] });
    assert.deepEqual(pk.current(result.songs).songs, result.songs);
});

test('actual watched keys and imported tracks combine without pulling in other songs of imported works', () => {
    const [a, b] = catalog.filter((a) => a.songs.length > 1);
    const songs = [...a.songs, ...b.songs];
    const rows = createRankCatalog(songs, [a.id], [{ ...b.songs[1] }]);
    assert.deepEqual(top({ source: [2] }, rows)[0].t, [b.songs[1]]);
    assert.equal(top({ source: [1, 2] }, rows).length, 2);
    assert.deepEqual(top({ source: [1] }, rows)[0].t, a.songs);
});

test('rating threshold is applied before the cutoff and does not constrain popularity or unrestricted mode', () => {
    const rows = catalog.slice(0, 3).map((entry, i) => ({
        ...entry,
        score: 9 - i,
        votes: [50, 500, 900][i],
        heat: 1000 - i,
    }));
    const options = { n: 1, minVotes: 500 };
    assert.equal(top({ ...options, method: 1 }, rows)[0].id, rows[1].id);
    assert.equal(top({ ...options, method: 0 }, rows)[0].id, rows[0].id);
    assert.equal(top({ ...options, method: 2 }, rows).length, 3);
});

test('insert-only and first-theme options also apply to manually added works', () => {
    const rows = catalog.slice(0, 2).map((entry) => ({
        ...entry,
        songs: ['ED', 'OP', 'IN', 'OP'].map((type, index) => ({
            ...entry.songs[0],
            title: entry.n + index,
            type,
            themeSequence: index === 1 ? 2 : 1,
        })),
    }));
    const settings = { ...all, method: 2, added: [rows[1].id] };
    assert.deepEqual(
        rankedSongs(rows, { ...settings, tracks: 3 }).map((t) => t.type),
        ['IN', 'IN'],
    );
    const first = rankedSongs(rows, { ...settings, tracks: 1, seq: 1 });
    assert.equal(first.length, 2);
    assert.ok(first.every((t) => t.type === 'OP' && t.themeSequence === 1));
});

test('backup restores ranked settings, and rejects invalid ranges and malformed overrides', () => {
    const parse = (ranked) =>
        parsePersonalBackup(
            JSON.stringify({
                format: 'anime-song-personal-backup',
                version: 1,
                data: {
                    game_settings_v1: JSON.stringify({ source: 'ranked', questionCount: 10, types: [], ranked }),
                },
            }),
        );
    assert.doesNotThrow(() => parse({ ...all, added: ['anilist:1'] }));
    assert.doesNotThrow(() => parse({ ...all, tracks: 3, minVotes: 1000 }));
    for (const value of [
        undefined,
        { ...all, minVotes: -1 },
        { ...all, tracks: 3, seq: 1 },
        { ...all, method: 3 },
        { ...all, months: [] },
        { ...all, added: [false] },
        { ...all, n: 0 },
    ])
        assert.throws(() => parse(value));
});
