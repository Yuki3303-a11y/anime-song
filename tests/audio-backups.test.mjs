import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { rankAudioCandidates } from '../audio-selection.mjs';
const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const source = app.slice(app.indexOf('async function fetchAudioInner('), app.indexOf('function getGuessValue('));
const song = { title: 'Re:Re:', anime: 'ERASED', animeCN: '只有我不存在的城市', artist: 'ASIAN KUNG-FU GENERATION', type: 'OP' };
function setup(localSong = song) {
    const calls = [];
    const context = { rejectedAudio: new Set(), gameState: { currentSong: localSong, failedYtVideos: new Set(), failedBiliVideos: new Set() },
        getAllSongs: () => [localSong], SEASONAL_POOLS: {}, audioSourcePref: 'smart',
        searchQuizItunesCandidates: async () => { calls.push('search'); return []; },
        searchQuizYouTubeCandidates: async () => [], searchBilibili: async () => null,
        getBilibiliAudioUrl: async id => { calls.push(id); return { url: `https://cdn.test/${id}` }; },
        buildBiliProxyUrl: url => url, biliProxyState: {}, rankAudioCandidates, sourceFailurePenalty: () => 0,
        settleWithin: promise => promise, GATHER_HARD: 8000, GATHER_GRACE: 700, STRONG_SCORE: 90,
        BILI_SEARCH_BUDGET: 10000, performance, Promise, Set, Map, Object, setTimeout, clearTimeout, AbortController, AbortSignal };
    vm.createContext(context);
    vm.runInContext(app.slice(app.indexOf('function rejectionKey('), app.indexOf('function forgetResolvedAudio(')) + source, context);
    return { context, calls };
}
test('a trusted backup is tried before searching and failed video IDs are not reused', async () => {
    const { context, calls } = setup();
    const result = await context.fetchAudioInner(song.title, song.artist, song.anime, 'key', new Set(), 'OP', 'smart',
        { yt: new Set(['blocked']), bili: new Set() }, null, song, [
            { source: 'youtube', videoId: 'blocked', title: 'ERASED OP Re:Re:' },
            { source: 'bilibili', bvid: 'backup', title: 'ERASED OP Re:Re:' }
        ]);
    assert.equal(result?.bvid, 'backup');
    assert.deepEqual(calls, ['backup']);
});
test('custom songs use their confirmed IDs and restricted modes still exclude other sources', async () => {
    const localSong = { ...song, youtubeVideoId: 'confirmed', bilibiliVideoId: 'confirmed-bv' };
    const { context, calls } = setup(localSong);
    const result = await context.fetchAudioInner(song.title, song.artist, song.anime, 'key', new Set(), 'OP', 'bilibili-only');
    assert.equal(result?.bvid, 'confirmed-bv');
    assert.deepEqual(calls, ['confirmed-bv']);
});
test('Bilibili skips unavailable streams and previously failed videos', async () => {
    const { context } = setup();
    const tried = [];
    const video = bvid => ({ bvid, title: 'ERASED OP Re:Re:' });
    context.searchBilibili = async () => ({ ...video('first'), _alternates: [video('next')] });
    context.getBilibiliAudioUrl = async id => {
        tried.push(id);
        return id === 'next' ? { url: 'https://cdn.test/next' } : null;
    };
    const resolve = failed => context.fetchAudioInner(song.title, song.artist, song.anime, 'key', new Set(), 'OP',
        'bilibili-only', { yt: new Set(), bili: new Set(failed) }, null, song);
    assert.equal((await resolve([]))?.bvid, 'next');
    assert.deepEqual(tried, ['first', 'next']);
    tried.length = 0;
    assert.equal((await resolve(['first']))?.bvid, 'next');
    assert.deepEqual(tried, ['next']);
});

test('an aborted prefetch makes no source requests or proxy-health changes', async () => {
    const { context, calls } = setup();
    const controller = new AbortController();
    controller.abort();
    const result = await context.fetchAudioInner(song.title, song.artist, song.anime, 'key', new Set(), 'OP', 'smart',
        { yt: new Set(), bili: new Set() }, controller.signal, song);
    assert.equal(result, null);
    assert.deepEqual(calls, []);
    assert.deepEqual(context.biliProxyState, {});
});
test('search results keep relation-confirmed alternatives but drop misleading title-only backups', async () => {
    const { context } = setup();
    context.searchQuizYouTubeCandidates = async () => [
        { source: 'youtube', videoId: 'main', title: 'ERASED OP Re:Re:' },
        { source: 'youtube', videoId: 'backup', title: 'Re:Re: ASIAN KUNG-FU GENERATION' },
        { source: 'youtube', videoId: 'weak', title: 'Re:Re:' }
    ];
    const result = await context.fetchAudioInner(song.title, song.artist, song.anime, 'key', new Set(), 'OP', 'smart');
    assert.deepEqual(Array.from(result?.alternatives || [], candidate => candidate.videoId), ['main', 'backup']);
});

test('candidate collection enforces its hard deadline even when every source hangs', async () => {
    const { context } = setup();
    context.GATHER_HARD = 20;
    context.searchQuizItunesCandidates = () => new Promise(() => {});
    context.searchQuizYouTubeCandidates = () => new Promise(() => {});
    context.searchBilibili = () => new Promise(() => {});
    context.settleWithin = (promise, ms, fallback) => {
        // Leave the independent Bilibili budget unresolved; only the gather deadline may release this test.
        if (ms >= 10000) return promise;
        let timer;
        return Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms); })])
            .finally(() => clearTimeout(timer));
    };
    const before = performance.now();
    assert.equal(await context.fetchAudioInner(song.title, song.artist, song.anime, 'key', new Set(), 'OP', 'smart'), null);
    assert.ok(performance.now() - before < 250);
});

test('expired resolved stream is searched again instead of reusing an old signed URL', async () => {
    const start = app.indexOf('function audioResultKey(');
    const end = app.indexOf('async function searchQuizItunesCandidates(', start);
    const old = { source: 'bilibili', url: 'expired', resolvedAt: Date.now() - 60 * 60 * 1000 };
    const cache = new Map([['Re:Re:|ASIAN KUNG-FU GENERATION|ERASED|OP|smart', old]]);
    const context = { rejectedAudio: new Set(), audioSourcePref: 'smart', gameState: { currentSong: song }, resolvedAudioCache: cache,
        fetchAudioInFlight: new Map(), fetchAudioInner: async () => ({ source: 'bilibili', url: 'fresh' }) };
    vm.createContext(context);
    vm.runInContext(app.slice(start, end), context);
    assert.equal((await context.fetchAudio(song.title, song.artist, song.anime, song.type)).url, 'fresh');
});

test('an expired Apple pin may be replaced by a fresh preview for the same recording', async () => {
    const pinned = { ...song, itunesPreviewUrl: 'expired' };
    const { context } = setup(pinned);
    context.searchQuizItunesCandidates = async () => ['expired', 'fresh'].map(url => ({
        source: 'itunes', title: song.title, artist: song.artist, url
    }));
    const result = await context.fetchAudioInner(song.title, song.artist, song.anime, 'key', new Set(), 'OP',
        'itunes-youtube', { itunes: new Set(['expired']) }, null, pinned);
    assert.equal(result?.url, 'fresh');
});

test('a known direct backup plays before another proxy lookup', async () => {
    const pinned = { ...song, bilibiliVideoId: 'slow' };
    const { context, calls } = setup(pinned);
    const result = await context.fetchAudioInner(song.title, song.artist, song.anime, 'key', new Set(), 'OP',
        'smart', {}, null, pinned, [{ source: 'itunes', title: song.title, artist: song.artist, url: 'direct' }]);
    assert.equal(result?.url, 'direct');
    assert.deepEqual(calls, []);
});

test('rejecting a recording skips pins and search results for that song only, including other uploads on the same platform', async () => {
    for (const [source, field, candidateId, resultId, pref] of [
        ['youtube', 'youtubeVideoId', 'videoId', 'ytVideoId', 'itunes-youtube'],
        ['bilibili', 'bilibiliVideoId', 'bvid', 'bvid', 'bilibili-only'],
        ['itunes', 'itunesPreviewUrl', 'url', 'url', 'itunes-youtube']
    ]) {
        const pinned = { ...song, [field]: 'wrong' };
        const { context } = setup(pinned);
        const candidates = ['wrong', 'right'].map(id => ({ source, [candidateId]: id, title: 'ERASED OP Re:Re:', artist: song.artist }));
        if (source === 'itunes') context.searchQuizItunesCandidates = async () => candidates.map(item => ({ ...item, title: song.title }));
        if (source === 'youtube') context.searchQuizYouTubeCandidates = async () => candidates;
        if (source === 'bilibili') context.searchBilibili = async () => ({ ...candidates[0], _alternates: [candidates[1]] });
        context.rejectedAudio.add(context.rejectionKey(pinned, { source, [resultId]: 'wrong' }));
        assert.equal(context.isRejectedAudio({ ...song, anime: 'Another anime' }, candidates[0]), false);
        const result = await context.fetchAudioInner(song.title, song.artist, song.anime, 'key', new Set(), 'OP', pref);
        assert.equal(result?.[resultId], 'right', source);
    }
});
