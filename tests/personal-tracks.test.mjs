import { test } from 'node:test';
import assert from 'node:assert/strict';
import { animeKey } from '../library-tools.mjs';
import { createRankCatalog, rankedSongs } from '../library-ranking.mjs';
import { createPersonalTracks, PERSONAL_KEY } from '../personal-tracks.mjs';
import { parsePersonalBackup } from '../personal-backup.mjs';
import { subjectId, matchSeries, themeCredits } from '../personal-metadata.mjs';

const storage = () => {
    const data = new Map();
    return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
};
const track = {
    origin: 'personal',
    personalId: 'a'.repeat(32),
    recordingId: 'b'.repeat(32),
    anime: '测试',
    animeCN: '测试',
    animeNative: '',
    coverImage: '',
    season: '2027-01',
    type: 'OP',
    title: '标题',
    artist: '',
};

test('recognize Bangumi subject links without treating numeric anime names as IDs', () => {
    assert.equal(subjectId('86'), null);
    assert.equal(subjectId('#340'), 340);
    assert.equal(subjectId('https://bgm.tv/subject/340?ref=x'), 340);
    assert.equal(subjectId('https://example.com/subject/340'), null);
});

test('metadata match needs a unique native title and matching premiere, even with a date offset', () => {
    const show = { animeNative: 'テスト！', date: '2027-01-01' };
    const hit = { id: 100, title: { native: 'テスト!' }, startDate: { year: 2027, month: 1, day: 2 } };
    const other = { ...hit, id: 200, startDate: { year: 2025, month: 1, day: 2 } };
    assert.equal(matchSeries(show, [other, hit]), 100);
    assert.equal(matchSeries(show, [other]), null);
    assert.equal(matchSeries(show, [hit, { ...hit, id: 300 }]), null);
    assert.equal(matchSeries({ ...show, date: '' }, [hit]), null);
    assert.equal(matchSeries({ ...show, animeNative: 'テスト 第2期' }, [hit]), null);
});

test('theme credits retain distinct openings and endings without guessing missing performers', () => {
    const song = {
        title: { romaji: 'A' },
        staff: [
            { role: 'Performance', artist: { name: { main: 'Band' } } },
            { role: 'Composer', alias: 'Writer' },
        ],
    };
    const op = { type: 'OP', song };
    assert.deepEqual(
        themeCredits([
            { type: 'ED', song: { title: { romaji: 'B' } } },
            op,
            op,
            { type: 'IN', song },
            { ...op, sequence: 2, song: { ...song, title: { romaji: 'C' } } },
        ]),
        [
            { type: 'OP', title: 'A', artist: 'Band', themeSequence: 1 },
            { type: 'OP', title: 'C', artist: 'Band', themeSequence: 2 },
            { type: 'ED', title: 'B', artist: '', themeSequence: 1 },
        ],
    );
});

test('personal works survive renames, missing recordings stay editable and out of games', async () => {
    const store = storage(),
        first = createPersonalTracks(store);
    await first.replace(track.personalId, [{ song: track }]);
    const loaded = createPersonalTracks(store);
    assert.deepEqual(loaded.all(), [track]);
    assert.deepEqual(loaded.playable(), []);
    assert.equal(await loaded.audio(track), null);
    assert.equal(animeKey(track), animeKey({ ...track, animeCN: '改名' }));
    await loaded.replace(track.personalId, []);
    assert.equal(store.getItem(PERSONAL_KEY), '[]');
    await assert.rejects(() => first.replace(track.personalId, [{ song: track }]), /刷新/);
});

test('personal source combines with follows, ranking never fabricates scores', () => {
    const followed = { anime: 'Followed', title: 'Example', type: 'ED', season: '2026-01' };
    const catalog = createRankCatalog([followed, track], [animeKey(followed)], []);
    const state = { source: [3], method: 2, start: '2000', end: '2027', months: [0], n: 30 };
    assert.deepEqual(rankedSongs(catalog, state), [track]);
    assert.equal(rankedSongs(catalog, { ...state, source: [1, 3] }).length, 2);
    assert.equal(rankedSongs(catalog, { ...state, method: 0 }).length, 0);
    assert.equal(rankedSongs(catalog, { ...state, method: 1, added: [animeKey(track)] }).length, 1);
});

test('personal metadata backup validates identities and rejects malformed tracks', () => {
    const parse = (song) =>
        parsePersonalBackup(
            JSON.stringify({
                format: 'anime-song-personal-backup',
                version: 1,
                data: { [PERSONAL_KEY]: JSON.stringify([song]) },
            }),
        );
    assert.doesNotThrow(() => parse(track));
    for (const invalid of [
        { fileId: 'not-an-id' },
        { type: 'X' },
        { title: '' },
        { coverImage: 'javascript:test' },
    ])
        assert.throws(() => parse({ ...track, ...invalid }));
});
