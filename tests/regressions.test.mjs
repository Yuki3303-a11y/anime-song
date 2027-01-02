import { animeAnswerKeyFor } from '../quiz-answers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { rankAudioCandidates } from '../audio-selection.mjs';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appSource = fs.readFileSync(path.join(root, 'app.js'), 'utf8').replace(/\r\n/g, '\n');

test('YouTube search returns when every API key is exhausted', () => {
  const start = appSource.indexOf('async function searchYouTube(query, song) {');
  const end = appSource.indexOf('// =====================================================================', start);
  const fn = appSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  const context = {
    youtubeCache: { get: () => null },
    YT_API_KEYS: ['key-1', 'key-2'],
    ytKeyIndex: 0,
    ytKeyExhausted: new Set([0, 1]),
    console: { error() {} },
  };
  vm.createContext(context);
  const result = vm.runInContext(`${fn}\nsearchYouTube('song', { title: 'song' })`, context, { timeout: 100 });
  return assert.doesNotReject(async () => assert.equal(await result, null));
});

test('full song YouTube lookup skips an unrelated first result', async () => {
  const start = appSource.indexOf('async function searchYouTube(query, song) {');
  const fn = appSource.slice(start, appSource.indexOf('// =====================================================================', start));
  const items = ['Wrong song | official', 'GO GHOST | THE GHOST IN THE SHELL OP'].map((title, i) => ({
    id: { videoId: String(i) }, snippet: { title, channelTitle: 'music' }
  }));
  const context = { youtubeCache: new Map(), YT_API_KEYS: ['key'], ytKeyIndex: 0, ytKeyExhausted: new Set(),
    AbortController, setTimeout, clearTimeout, YT_TIMEOUT: 1000, rankAudioCandidates,
    fetch: async () => ({ status: 200, json: async () => ({ items }) }) };
  vm.createContext(context);
  const lookup = vm.runInContext(fn + '\nsearchYouTube', context);
  assert.equal(await lookup('GO GHOST', { title: 'GO GHOST', anime: 'THE GHOST IN THE SHELL', type: 'OP' }), '1');
});

test('quiz audio error recovery remains installed after loading a question', () => {
  const load = appSource.indexOf('function loadQuestion() {');
  const next = appSource.indexOf('function buildBiliProxyUrl(', load);
  assert.ok(load >= 0 && next > load);
  assert.equal(appSource.slice(load, next).includes('audio.onerror ='), false);
  assert.equal((appSource.match(/audio\.onerror\s*=/g) || []).length, 1);
});

test('preferred Bilibili source cannot return an iTunes cache entry', () => {
  const start = appSource.indexOf('async function fetchAudio(');
  const end = appSource.indexOf('async function fetchAudioInner(', start);
  const fn = appSource.slice(start, end);
  const context = {
    audioCache: { get: () => ({ url: 'https://example.test/preview', source: 'itunes' }), delete() {} },
    audioSourcePref: 'bilibili-only',
    normalizeAudioEntry: x => x,
    isRejectedAudio: () => false, audioResultKey: (...parts) => parts.join('|'), resolvedAudioCache: new Map(),
    fetchAudioInFlight: new Map(),
    gameState: { currentSong: null },
    fetchAudioInner: async () => ({ url: 'https://example.test/bili', source: 'bilibili' }),
  };
  vm.createContext(context);
  return vm.runInContext(`${fn}\nfetchAudio('title', 'artist', 'anime')`, context)
    .then(result => assert.equal(result.source, 'bilibili'));
});

test('library preview shares the exact Bilibili-only question search', async () => {
  const start = appSource.indexOf('async function fetchAudio(');
  const end = appSource.indexOf('async function fetchAudioInner(', start);
  const calls = [];
  const context = {
    audioCache: { get: () => null, delete() {} }, audioSourcePref: 'bilibili-only',
    normalizeAudioEntry: x => x, fetchAudioInFlight: new Map(),
    isRejectedAudio: () => false, audioResultKey: (...parts) => parts.join('|'), resolvedAudioCache: new Map(),
    gameState: { currentSong: { type: 'OP' } },
    fetchAudioInner: async (...args) => { calls.push(args[6]); return { url: 'ok' }; },
  };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  await Promise.all([
    context.fetchAudio('Song', 'Artist', 'Anime', 'OP'),
    context.fetchAudio('Song', 'Artist', 'Anime', 'OP'),
  ]);
  assert.deepEqual(calls, ['bilibili-only']);
});

test('local audio proxy rejects non-Bilibili and non-HTTPS stream URLs', () => {
  const source = fs.readFileSync(path.join(root, 'bili-proxy.mjs'), 'utf8');
  const start = source.indexOf('function pipeStream(');
  const end = source.indexOf('// ---------- HTTP 服务 ----------', start);
  const fn = source.slice(start, end);
  const policy = source.slice(source.indexOf('const STREAM_HOST_SUFFIXES ='), source.indexOf('// ---------- B站 API 请求'));
  let upstreamCalls = 0;
  let lastOptions;
  const context = {
    URL,
    UA: 'test', REFERER: 'test',
    http: { get(options) { upstreamCalls++; lastOptions = options; return { setTimeout() {}, on() {} }; } },
    https: { get(options) { upstreamCalls++; lastOptions = options; return { setTimeout() {}, on() {} }; } },
  };
  vm.createContext(context);
  vm.runInContext(policy + fn, context);
  const response = () => ({ status: null, writeHead(code) { this.status = code; }, end() {} });
  for (const url of ['http://127.0.0.1:8080/private', 'https://example.com/audio', 'http://upos-sz-mirrorcos.bilivideo.com/audio']) {
    const res = response();
    context.pipeStream(res, url, {});
    assert.equal(res.status, 403, url);
  }
  assert.equal(upstreamCalls, 0);
  context.pipeStream(response(), 'https://upos-sz-mirrorcos.bilivideo.com/audio?token=a%2Fb', {});
  assert.equal(lastOptions.path, '/audio?token=a%2Fb');
  assert.match(source, /server\.listen\(PORT, ['"]127\.0\.0\.1['"]/);
  assert.equal(source.includes('pipeStream(res, decodeURIComponent(streamParam), req)'), false);
});

test('Vercel stream proxy preserves byte range response', async () => {
  const source = fs.readFileSync(path.join(root, 'api/search.js'), 'utf8');
  let requestOptions;
  const upstream = {
    statusCode: 206,
    headers: { 'content-type': 'audio/mp4', 'content-length': '100', 'content-range': 'bytes 0-99/1000' },
    pipe(res) { res.piped = true; },
  };
  const https = {
    get(options, callback) {
      requestOptions = options;
      callback(upstream);
      return { setTimeout() {}, on() {} };
    },
  };
  const context = {
    require(name) {
      if (name === 'https') return https;
      if (name === 'http') return https;
      if (name === 'url') return { URL };
      if (name === 'spark-md5') return { hash: () => '' };
      throw new Error(name);
    },
    module: { exports: null }, process: { env: {} }, URLSearchParams, AbortController,
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  const res = {
    headers: {}, statusCode: 200,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    end() { return this; },
    json() { return this; },
  };
  await context.module.exports({ method: 'GET', headers: { range: 'bytes=0-99' }, query: { stream: 'https://upos-sz-mirrorcos.bilivideo.com/audio?token=a%2Fb' } }, res);
  assert.equal(requestOptions.headers.Range, 'bytes=0-99');
  assert.equal(requestOptions.path, '/audio?token=a%2Fb');
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers['content-range'], 'bytes 0-99/1000');
  assert.equal(res.piped, true);
});

test('Vercel stream proxy retries an allowed backup CDN', async () => {
  const source = fs.readFileSync(path.join(root, 'api/search.js'), 'utf8');
  const hosts = [];
  const https = {
    get(options, callback) {
      hosts.push(options.hostname);
      const primary = hosts.length === 1;
      queueMicrotask(() => callback({
        statusCode: primary ? 567 : 206,
        headers: primary ? {} : { 'content-type': 'audio/mp4' },
        resume() {},
        pipe(res) { res.piped = true; },
      }));
      return { setTimeout() {}, on() {}, destroy() {} };
    },
  };
  const context = {
    require(name) {
      if (name === 'https' || name === 'http') return https;
      if (name === 'url') return { URL };
      if (name === 'spark-md5') return { hash: () => '' };
      throw new Error(name);
    },
    module: { exports: null }, process: { env: {} }, URLSearchParams, AbortController,
    setTimeout, clearTimeout, queueMicrotask,
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  const res = {
    headers: {}, headersSent: false, statusCode: 200,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; this.headersSent = true; return this; },
    end() { return this; }, json() { return this; },
  };
  await context.module.exports({ method: 'GET', headers: {}, query: {
    stream: 'https://primary.bilivideo.com/audio',
    backup: 'https://backup.bilivideo.com/audio',
  } }, res);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(hosts, ['primary.bilivideo.com', 'backup.bilivideo.com']);
  assert.equal(res.statusCode, 206);
  assert.equal(res.piped, true);
});

test('Vercel resolves compact MP4 when the DASH response has no usable audio', async () => {
  const source = fs.readFileSync(path.join(root, 'api/search.js'), 'utf8');
  const videoUrl = 'https://upos-sz-mirrorcos.bilivideo.com/fallback.mp4';
  const playRequests = [];
  const https = {
    get(options, callback) {
      const url = new URL(options.path, 'https://api.bilibili.com');
      const listeners = {};
      let data = {};
      if (url.pathname.endsWith('/view')) data = { cid: 1, duration: 91 };
      if (url.pathname.endsWith('/playurl')) {
        const mode = url.searchParams.get('fnval');
        playRequests.push(mode);
        data = mode === '16' ? { dash: { audio: [] } } : { format: 'mp4', durl: [{ url: videoUrl }] };
      }
      callback({ on(event, listener) { listeners[event] = listener; } });
      listeners.data(JSON.stringify({ code: 0, data }));
      listeners.end();
      return { setTimeout() {}, on() {} };
    },
  };
  const context = {
    require(name) {
      if (name === 'https') return https;
      if (name === 'url') return { URL };
      if (name === 'spark-md5') return { hash: () => '' };
      throw new Error(name);
    },
    module: { exports: null }, process: { env: {} }, URLSearchParams, AbortSignal,
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  const res = {
    statusCode: 200, setHeader() {},
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  await context.module.exports({ method: 'GET', headers: {}, query: { bvid: 'BV1y1Mh6HEB5' } }, res);
  assert.deepEqual(playRequests, ['16', '1']);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.url, videoUrl);
  assert.equal(res.body.duration, 91);
});

test('PK preserves a permission error without retrying the same request', async () => {
  const start = appSource.indexOf('function pkDenied(');
  const end = appSource.indexOf('function spawnSparkles(', start);
  const context = vm.createContext({ PK_RETRY_COUNT: 3, PK_RETRY_DELAY: 0, setTimeout, console });
  vm.runInContext(appSource.slice(start, end), context);
  const denial = new Error('permission_denied');
  let attempts = 0;
  await assert.rejects(context.retryPK(async () => { attempts++; throw denial; }, 'join'), e => e === denial);
  assert.equal(attempts, 1);
});

test('PK first click waits for login, ignores duplicate clicks and releases lobby buttons', async () => {
  const start = appSource.indexOf('let pkBusy = false;');
  const end = appSource.indexOf('async function pkCreate()', start);
  const button = {};
  const lobby = { querySelectorAll: () => [button], classList: { contains: () => false } };
  let complete;
  const login = new Promise(resolve => { complete = resolve; });
  const context = vm.createContext({ user: null, navigator: { onLine: true }, $: () => lobby, connectFirebase: () => login });
  vm.runInContext(appSource.slice(start, end), context);
  let attempts = 0;
  const create = () => context.withLobby('create', () => { attempts++; });
  const first = create();
  await create();
  assert.equal(attempts, 0);
  assert.equal(button.disabled, true);
  complete(true);
  await first;
  assert.equal(attempts, 1);
  assert.equal(button.disabled, false);
});

test('PK room creation does not overwrite an existing four-digit room', async () => {
  const start = appSource.indexOf('let pkBusy = false;');
  const end = appSource.indexOf('async function pkJoin() {', start);
  const fn = appSource.slice(start, end);
  const rooms = new Map([['rooms/1000', { host: 'another-player', status: 'waiting' }]]);
  let entered;
  let nextRandom = 0;
  const songs = [{ title: 'song' }];
  const context = {
    user: { uid: 'new-player' }, db: {}, roomId: null,
    $: () => ({ querySelectorAll: () => [], classList: { contains: () => false } }),
    navigator: { onLine: true },
    Math: { floor: Math.floor, random: () => nextRandom++ / 10 },
    pkInitial: {}, pkLibrary: { draw: () => ({ pool: 'legacy', questions: [1] }) },
    buildPlaylist: songs => songs,
    serverTimestamp: () => 123,
    ref: (_db, key) => key,
    retryPK: fn => fn(),
    runTransaction: async (key, change) => {
      const value = change(rooms.get(key) || null);
      if (value === undefined) return { committed: false };
      rooms.set(key, value);
      return { committed: true };
    },
    set: async (key, value) => { rooms.set(key, value); },
    enterRoom: id => { entered = id; },
    notify: () => {},
    console: { error() {} },
  };
  vm.createContext(context);
  await vm.runInContext(`${fn}\npkCreate()`, context);
  assert.equal(rooms.get('rooms/1000').host, 'another-player');
  assert.equal(entered, '1900');
  assert.equal(rooms.get('rooms/1900').host, 'new-player');
  assert.deepEqual(Array.from(rooms.get('rooms/1900').questions), [1]);
});

test('PK joining cannot replace a guest who joined concurrently', async () => {
  const start = appSource.indexOf('async function pkJoin() {');
  const end = appSource.indexOf('function pkShare() {', start);
  const fn = appSource.slice(start, end);
  const room = { host: 'host-player', guest: 'other-guest', status: 'waiting', scores: { 'host-player': 0, 'other-guest': 0 } };
  let entered = false;
  const context = {
    pkBusy: false, user: { uid: 'new-guest' }, navigator: { onLine: true },
    pkLibrary: { resolve: () => true },
    $: () => ({ value: '1234' }), db: {}, roomId: null,
    withLobby: (_action, task) => task(),
    ref: (_db, key) => key,
    retryPK: fn => fn(),
    get: async () => ({ exists: () => true, val: () => ({ ...room, guest: null }) }),
    update: async (_key, change) => { room.guest = change.guest; },
    runTransaction: async (_key, change) => {
      const next = change(room);
      if (next === undefined) return { committed: false, snapshot: { val: () => room } };
      Object.assign(room, next);
      return { committed: true, snapshot: { val: () => room } };
    },
    enterRoom: () => { entered = true; },
    notify: () => {}, console: { error() {} },
  };
  vm.createContext(context);
  await vm.runInContext(`${fn}\npkJoin()`, context);
  assert.equal(room.guest, 'other-guest');
  assert.equal(entered, false);
});

test('PK can join with an empty transaction cache and refuses self-join', async () => {
  const start = appSource.indexOf('async function pkJoin() {');
  const end = appSource.indexOf('function pkShare()', start);
  const room = { host: 'host', status: 'waiting', scores: { host: 0 } };
  const entered = [];
  const ctx = vm.createContext({
    user: { uid: 'host' }, db: {}, $: () => ({ value: '1234' }), ref: () => 'rooms/1234',
    pkLibrary: { resolve: () => true },
    withLobby: (_action, task) => task(), retryPK: fn => fn(), notify() {},
    get: async () => ({ exists: () => true, val: () => room }),
    runTransaction: async (_ref, fn) => {
      const first = fn(null);
      assert.equal(first.guest, 'guest');
      assert.equal(first.scores.guest, 0);
      return { committed: !!fn(room) };
    },
    enterRoom: id => entered.push(id),
  });
  vm.runInContext(appSource.slice(start, end), ctx);
  await ctx.pkJoin();
  assert.deepEqual(entered, []);
  ctx.user.uid = 'guest';
  await ctx.pkJoin();
  assert.deepEqual(entered, ['1234']);
});

test('PK result waits for the other player before declaring a winner', () => {
  const start = appSource.indexOf('function renderPKResult()');
  const end = appSource.indexOf('function endGame()', start);
  const nodes = {};
  const gameState = { score: 11, opponentScore: 0, opponentFinished: false };
  const ctx = vm.createContext({ gameState, $: id => nodes[id] ??= {} });
  vm.runInContext(appSource.slice(start, end), ctx);
  ctx.renderPKResult();
  assert.equal(nodes.endTitle.textContent, '等待对手完成');
  Object.assign(gameState, { opponentFinished: true, opponentScore: 23 });
  ctx.renderPKResult();
  assert.equal(nodes.endTitle.textContent, '你输了...');
  assert.equal(nodes.endScore.textContent, '11 : 23');
});

test('PK start is reserved for the host after a guest joins', async () => {
  const start = appSource.indexOf('async function pkStart() {');
  const end = appSource.indexOf('function enterRoom(', start);
  const fn = appSource.slice(start, end);
  const room = { host: 'host-player', guest: 'guest-player', status: 'waiting' };
  const context = {
    roomId: '1234', user: { uid: 'guest-player' }, db: {}, pkSaving: false, pkEditing: false,
    ref: (_db, key) => key,
    update: async (_key, change) => Object.assign(room, change),
    runTransaction: async (_key, change) => {
      const next = change(room);
      if (next === undefined) return { committed: false };
      Object.assign(room, next);
      return { committed: true };
    },
    notify() {}, console: { error() {} },
  };
  vm.createContext(context);
  await vm.runInContext(`${fn}\npkStart()`, context);
  assert.equal(room.status, 'waiting');
});

test('an older review audio request cannot replace the current review song', async () => {
  const start = appSource.indexOf('function loadQuestion() {');
  const end = appSource.indexOf('function buildBiliProxyUrl(', start);
  const fn = appSource.slice(start, end);
  const pending = [];
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { textContent: '', style: {}, classList: { add() {}, remove() {}, contains() { return false; } }, disabled: false });
    return elements.get(id);
  };
  const gameState = {
    playlist: [{ title: 'first', anime: 'A' }, { title: 'second', anime: 'B' }],
    questionIndex: 0, viewingHistory: true,
    answerHistory: [
      { song: { title: 'first', anime: 'A', artist: 'one' }, isCorrect: true },
      { song: { title: 'second', anime: 'B', artist: 'two' }, isCorrect: true },
    ],
    fetchGeneration: 0,
  };
  const audio = { src: '', pause() {} };
  const context = {
    gameState, audio, progressFill: { style: {} }, $, stopQuizYT() {},
    clearQuizMediaTimeout() {}, stopQuestionLoad() {}, setQuizMediaState() {},
    renderHistoryOptions() {}, showSongInfo() {}, updateNavButtons() {}, animateScore() {},
    fetchAudio: () => new Promise(resolve => pending.push(resolve)),
    quizYT: {}, endGame() {},
  };
  vm.createContext(context);
  vm.runInContext(fn, context);
  context.loadQuestion();
  gameState.questionIndex = 1;
  context.loadQuestion();
  pending[1]({ url: 'https://example.test/second', source: 'itunes' });
  await Promise.resolve();
  pending[0]({ url: 'https://example.test/first', source: 'itunes' });
  await Promise.resolve();
  assert.equal(audio.src, 'https://example.test/second');
});

test('answer shows inline result and navigation without waiting for detail popup', () => {
  const start = appSource.indexOf('function matchesQuizAnswer(');
  const end = appSource.indexOf('function showSongInfo(', start);
  const fn = appSource.slice(start, end);
  const firstSong = { anime: 'A', title: 'first', artist: 'one' };
  const gameState = {
    isLocked: false, hints: { h1: false, h2: false }, currentSong: firstSong,
    guessType: 'anime', answerHistory: [], score: 0, combo: 0, correctCount: 0,
    questionIndex: 0, fetchGeneration: 1,
  };
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { classList: { add() {}, remove() {} }, innerHTML: '', style: {} });
    return elements.get(id);
  };
  let resultCount = 0;
  let navUpdates = 0;
  const option = textContent => ({ textContent, dataset: {}, classList: { add() {} }, setAttribute() {} });
  const correct = option('A');
  const picked = option('B');
  const context = {
    animeAnswerKeyFor, gameState, $, audio: { pause() {} }, stopQuizYT() {}, beep() {}, flashScreen() {},
    showSongInfo() { resultCount++; }, animateScore() {}, updateNavButtons() { navUpdates++; },
    getGuessValue: song => song.anime,
    document: { querySelectorAll: selector => selector === '.opt-btn' ? [correct, picked] : [] },
    setTimeout: () => assert.fail('answer should not wait for a timer'),
    showAnimeDetail: () => assert.fail('answer should not open the detail panel automatically'),
  };
  vm.createContext(context);
  vm.runInContext(fn, context);
  context.handleAnswer(picked, 'B');
  assert.equal(resultCount, 1);
  assert.equal(navUpdates, 1);
  assert.equal(picked.dataset.answerMark, '你选的');
  assert.equal(correct.dataset.answerMark, '正确答案');
  assert.ok(picked.disabled && correct.disabled);
});

test('answer immediately reveals the left detail while leaving the question player intact', () => {
  const start = appSource.indexOf('function showSongInfo(isCorrect) {');
  const end = appSource.indexOf('function showCombo()', start);
  assert.ok(start >= 0 && end > start);
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) {
      const classes = new Set();
      elements.set(id, { textContent: '', style: {}, classList: {
        add(name) { classes.add(name); }, contains(name) { return classes.has(name); },
      } });
    }
    return elements.get(id);
  };
  const song = { title: 'Opening', anime: 'Anime', artist: 'Singer' };
  const detailCalls = [];
  const context = {
    $, gameState: { currentSong: song, questionIndex: 0, playlist: [song], viewingHistory: false },
    animeLabel: value => value.anime,
    showAnimeDetail: (value, options) => detailCalls.push({ value, options }),
  };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  context.showSongInfo(true);
  assert.equal($('gameAudioPanel').classList.contains('answered'), true);
  assert.equal(detailCalls.length, 1);
  assert.equal(detailCalls[0].value, song);
  assert.equal(detailCalls[0].options.auto, true);
});

test('the next button exists outside the answer reveal and unlocks only after answering', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(html.indexOf('id="optionsGrid"') < html.indexOf('id="answerNextBtn"'));
  assert.ok(html.indexOf('id="answerNextBtn"') < html.indexOf('id="songInfo"'));
  const start = appSource.indexOf('function updateNavButtons() {');
  const end = appSource.indexOf('function renderHistoryOptions(', start);
  const primary = {};
  const gameState = { playlist: ['first', 'last'], questionIndex: 0, isLocked: false, viewingHistory: false };
  const context = { gameState, $: id => id === 'answerNextBtn' ? primary : null };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  context.updateNavButtons();
  assert.equal(primary.disabled, true);
  gameState.isLocked = true;
  context.updateNavButtons();
  assert.equal(primary.disabled, false);
  assert.equal(primary.textContent, '下一题 →');
  gameState.questionIndex = 1;
  context.updateNavButtons();
  assert.equal(primary.textContent, '查看结果 →');
});

test('home cover controls page through all seasonal posters', () => {
  const start = appSource.indexOf('const homeGallerySeason =');
  const end = appSource.indexOf("$('inlineDetailHost').appendChild", start);
  assert.ok(start >= 0 && end > start);
  const songs = Array.from({ length: 7 }, (_, index) => ({ anilistId: index + 1, animeCN: `番剧${index + 1}`, anime: `Anime${index + 1}` }));
  const springSong = { anilistId: 8, animeCN: '春番', anime: 'Spring Anime' };
  const covers = Object.fromEntries([...songs, springSong].map(song => [song.anilistId, `cover-${song.anilistId}.jpg`]));
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { src: '', textContent: '', innerHTML: '' });
    return elements.get(id);
  };
  const context = { $, SEASONAL_POOLS: { '2026-07': songs, '2026-04': [springSong] }, SEASONAL_COVERS: covers,
    document: { querySelectorAll: () => [] }, escapeHTML: value => value };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  context.renderHomeAnimeGallery();
  assert.match($('homeAnimePosters').innerHTML, /番剧6/);
  assert.doesNotMatch($('homeAnimePosters').innerHTML, /番剧7/);
  assert.equal($('homeGalleryCount').textContent, '1 / 2');
  context.shiftHomeAnime('gallery', 1);
  assert.match($('homeAnimePosters').innerHTML, /番剧7/);
  assert.doesNotMatch($('homeAnimePosters').innerHTML, /番剧1/);
  assert.equal($('homeGalleryCount').textContent, '2 / 2');
  context.shiftHomeAnime('gallery', 1);
  assert.match($('homeAnimePosters').innerHTML, /番剧1/);
});

test('homepage seasonal gallery follows the newest published quarter', () => {
  const start = appSource.indexOf('const homeGallerySeason =');
  const end = appSource.indexOf("$('inlineDetailHost').appendChild", start);
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { src: '', textContent: '', innerHTML: '' });
    return elements.get(id);
  };
  const fall = { anilistId: 8, animeCN: '秋番', anime: 'Autumn Anime' };
  const context = { $, SEASONAL_POOLS: { '2026-07': [{ anilistId: 1, animeCN: '夏番' }], '2026-10': [fall] },
    SEASONAL_COVERS: { 1: 'summer.jpg', 8: 'autumn.jpg' }, document: { querySelectorAll: () => [] }, escapeHTML: value => value };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  context.renderHomeAnimeGallery();
  assert.equal($('homeGalleryCount').textContent, '1 / 1');
  assert.equal($('homeAnimeSeasonLabel').textContent, '2026 · 10 月');
  assert.equal($('homeAnimeTitle').textContent, '当季新番');
  assert.match($('homeAnimePosters').innerHTML, /秋番/);
  assert.doesNotMatch($('homeAnimePosters').innerHTML, /夏番/);
});

test('replaying the question after opening full audio restores the quiz clip', () => {
  const start = appSource.indexOf('function togglePlay() {'), end = appSource.indexOf('function stopQuizYT()', start);
  assert.ok(start >= 0 && end > start);
  let stoppedFull = 0;
  const audio = { src: 'full-version', play: () => Promise.resolve(), pause() {} };
  const elements = new Map([['fullPlayer', { style: { display: 'block' } }]]);
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { classList: { add() {}, remove() {} }, innerHTML: '' });
    return elements.get(id);
  };
  const context = {
    $, audio, audioContext: null, playLock: false, quizYT: { active: false },
    gameState: { isPlaying: false, lastAudioResult: { url: 'quiz-clip', source: 'bilibili' } },
    stopFullPlayer() { stoppedFull++; $('fullPlayer').style.display = 'none'; },
    setQuizMediaState() {}, sourceLabel: source => source,
    recoverQuestionAudio() {}, setTimeout: () => 1, clearTimeout() {},
  };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  context.togglePlay();
  assert.equal(stoppedFull, 1);
  assert.equal(audio.src, 'quiz-clip');
});

test('PK review waits for both submissions and ignores a response arriving after rematch', async () => {
  const start = appSource.indexOf('async function refreshPKReview()');
  const end = appSource.indexOf('function renderOpponentLine', start);
  let reads = 0, finish;
  const review = { submitted: false, status: 'idle', opponent: 'b' };
  const gameState = { opponentFinished: true, pkReview: review };
  const ctx = vm.createContext({
    gameState, roomId: '1234', db: {}, updateRecapSummary() {},
    $: () => ({ querySelectorAll: () => [] }), ref: (_, key) => key,
    retryPK: fn => fn(), get(path) {
      assert.equal(path, 'reviews/1234/b');
      reads++;
      return new Promise(resolve => { finish = resolve; });
    }
  });
  vm.runInContext(appSource.slice(start, end), ctx);
  await ctx.refreshPKReview();
  review.submitted = true;
  gameState.opponentFinished = false;
  await ctx.refreshPKReview();
  assert.equal(reads, 0);
  gameState.opponentFinished = true;
  const request = ctx.refreshPKReview();
  await ctx.refreshPKReview();
  assert.equal(reads, 1);
  gameState.pkReview = { status: 'idle', rows: null };
  finish({ val: () => ({ round: 1, picks: '1234123412' }) });
  await request;
  assert.deepEqual(gameState.pkReview, { status: 'idle', rows: null });
});

test('recap retains original order across skipped questions and mixed answer types', () => {
  const start = appSource.indexOf('function recapRows(state)');
  const end = appSource.indexOf('function openRecap()', start);
  const ctx = vm.createContext({ getGuessValue: (song, type) => song[type] });
  vm.runInContext(appSource.slice(start, end), ctx);
  const rows = ctx.recapRows({
    playlist: [{ anime: 'A' }, { artist: 'Band' }, { title: 'Song' }],
    answerHistory: [
      { questionIndex: 0, guessType: 'anime', selected: 'A', correctValue: 'A', isCorrect: true },
      { questionIndex: 2, guessType: 'song', selected: 'Other', correctValue: 'Song', isCorrect: false }
    ],
    skipped: new Map([[1, { guessType: 'artist', message: 'unavailable' }]])
  });
  assert.deepEqual(Array.from(rows, row => row.result), ['correct', 'skip', 'wrong']);
  assert.equal(rows[1].answer, 'Band');
  assert.equal(rows[2].picked, 'Other');
  assert.equal(rows[2].answer, 'Song');
});

test('unplayable skipped questions do not count as answered in the result', () => {
  const start = appSource.indexOf('function endGame() {');
  const end = appSource.indexOf('function restartGame() {', start);
  const fn = appSource.slice(start, end);
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { classList: { add() {} }, textContent: '' });
    return elements.get(id);
  };
  const storage = new Map();
  const context = {
    $,
    renderRematchButton() {},
    gameState: {
      mode: 'single', playlist: Array(10).fill({}), answerHistory: Array(8).fill({}),
      correctCount: 7, score: 80, maxCombo: 4, gameMode: 'anime',
    },
    spawnCelebration() {},
    localStorage: {
      getItem: key => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
    },
  };
  vm.createContext(context);
  vm.runInContext(fn, context);
  context.endGame();
  assert.equal($('endScore').textContent, '7 / 8');
  assert.equal(JSON.parse(storage.get('aq_rec'))[0].n, 8);
  context.gameState.finished = false;
  context.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  let warning = '';
  context.notify = message => { warning = message; };
  context.endGame();
  assert.equal($('endScore').textContent, '7 / 8');
  assert.match(warning, /未保存/);
});

test('saved localhost proxy URLs still reach the loopback-only listener', () => {
  const start = appSource.indexOf('function normalizeLocalProxyUrl(');
  const end = appSource.indexOf('window.BILI_WORKER_URL =', start);
  assert.ok(start >= 0 && end > start);
  const context = {};
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  assert.equal(context.normalizeLocalProxyUrl('http://localhost:8765'), 'http://127.0.0.1:8765');
  assert.equal(context.normalizeLocalProxyUrl('https://anime-song-gamma.vercel.app'), 'https://anime-song-gamma.vercel.app');
});

test('Bilibili matching normalizes Unicode punctuation and accepts Chinese song aliases', () => {
  const start = appSource.indexOf('function normalizeBiliText(');
  const end = appSource.indexOf('async function searchBilibili(', start);
  assert.ok(start >= 0 && end > start, 'Bilibili normalization helpers are missing');
  const context = {};
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  assert.equal(context.normalizeBiliText('ＫＩＣＫ－ＢＡＣＫ！'), 'kickback');
  assert.equal(context.biliTitleMatches('【冰菓 OP】温柔的理由 高音质', ['Yasashisa no Riyuu', '温柔的理由']), true);
});

test('each Bilibili search strategy receives a fresh timeout controller', () => {
  const start = appSource.indexOf('async function searchBilibili(');
  const end = appSource.indexOf('async function getBilibiliAudioUrl(', start);
  assert.ok(start >= 0 && end > start);
  const fn = appSource.slice(start, end);
  const tryStart = fn.indexOf('async function trySearch(');
  const tryEnd = fn.indexOf('function scoreResult(', tryStart);
  assert.ok(tryStart >= 0 && tryEnd > tryStart);
  assert.match(fn.slice(tryStart, tryEnd), /new AbortController\(\)/);
  assert.doesNotMatch(fn.slice(0, tryStart), /new AbortController\(\)/);
});

test('Bilibili proxy URL carries the backup CDN URL', () => {
  const start = appSource.indexOf('function buildBiliProxyUrl(');
  const end = appSource.indexOf('// In-flight dedup', start);
  assert.ok(start >= 0 && end > start);
  const context = { window: { BILI_WORKER_URL: 'http://127.0.0.1:8765' } };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  const value = context.buildBiliProxyUrl(
    'https://primary.bilivideo.com/audio',
    'https://backup.bilivideo.com/audio',
  );
  assert.match(value, /backup=/);
  assert.equal(new URL(value).searchParams.get('backup'), 'https://backup.bilivideo.com/audio');
});

test('automatic recovery remembers earlier failed sources and moves to a new source', async () => {
  const start = appSource.indexOf('async function recoverQuestionAudio(');
  const end = appSource.indexOf('function buildBiliProxyUrl(', start);
  assert.ok(start >= 0 && end > start);
  const seen = [];
  const gameState = {
    recoveringAudio: false, isLocked: false,
    currentSong: { title: 'song', anime: 'anime', artist: 'artist' },
    lastAudioResult: { source: 'itunes', url: 'https://itunes.test/clip' },
    mediaRetryCount: 0, fetchGeneration: 1,
    failedAudioSources: new Set(), failedBiliVideos: new Set(), failedItunesUrls: new Set(),
  };
  const context = {
    gameState,
    clearQuizMediaTimeout() {}, startQuestionLoad() {}, stopQuizYT() {}, setQuizMediaState() {},
    audio: { pause() {} }, audioCache: { delete() {} },
    forgetResolvedAudio() {}, noteSourceFailure() {}, recordLocalAudioCheck() {}, audioSourcePref: 'smart',
    fetchAudioInner: async (_title, _artist, _anime, _key, excluded) => {
      seen.push([...excluded]);
      return { source: 'youtube', url: 'yt:abc' };
    },
    prepareQuestionAudio(result) { gameState.lastAudioResult = result; },
    skipUnplayableQuestion() {},
  };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  await context.recoverQuestionAudio('failed');
  await context.recoverQuestionAudio('failed again');
  assert.deepEqual([...gameState.failedItunesUrls], ['https://itunes.test/clip']);
  assert.deepEqual(seen, [[], ['youtube']]);
});

test('manual reload retries the selected source even in Bilibili-only mode', async () => {
  const start = appSource.indexOf('async function retryQuestionAudio()');
  const end = appSource.indexOf('function buildBiliProxyUrl(', start);
  assert.ok(start >= 0 && end > start, 'manual reload helper is missing');
  const excluded = [];
  const gameState = {
    recoveringAudio: false, isLocked: false,
    currentSong: { title: 'song', anime: 'anime', artist: 'artist' },
    lastAudioResult: { source: 'bilibili', bvid: 'bad' },
    fetchGeneration: 1, failedAudioSources: new Set(['bilibili']),
    failedBiliVideos: new Set(['bad']),
  };
  const context = {
    gameState, clearQuizMediaTimeout() {}, startQuestionLoad() {}, stopQuestionLoad() {}, stopQuizYT() {},
    audioSourcePref: 'bilibili-only',
    audio: { pause() {} }, setQuizMediaState() {},
    audioCache: { delete() {} }, bilibiliAudioCache: { delete() {} },
    forgetResolvedAudio() {},
    fetchAudioInner: async (_title, _artist, _anime, _key, sources) => {
      excluded.push([...sources]);
      return { source: 'bilibili', url: 'https://cdn.test/audio' };
    },
    prepareQuestionAudio() {}, skipUnplayableQuestion() {},
    console: { error() {} },
  };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  await context.retryQuestionAudio();
  assert.deepEqual(excluded, [[]]);
  assert.equal(gameState.failedAudioSources.size, 0);
  assert.equal(gameState.failedBiliVideos.size, 0);
});

test('question answers are disabled as soon as they are rendered during loading', () => {
  const start = appSource.indexOf('function renderOptions(song) {');
  const end = appSource.indexOf('// =====================================================================\n// Hint System', start);
  const buttons = [];
  const grid = { innerHTML: '', appendChild(button) { buttons.push(button); } };
  const context = {
    gameState: { mediaState: 'searching', guessType: 'anime' },
    getGuessValue: () => 'A', buildWrongOptions: () => ['B', 'C', 'D'],
    shuffle: values => values, $: () => grid,
    document: { createElement: () => ({ dataset: {}, style: {} }) },
    handleAnswer() {},
  };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  context.renderOptions({});
  assert.equal(buttons.length, 4);
  assert.deepEqual(buttons.map(button => button.disabled), [true, true, true, true]);
});

test('one player volume update applies to native audio, YouTube, and every slider', () => {
  const start = appSource.indexOf('const PLAYER_VOLUME_KEY');
  const end = appSource.indexOf('// =====================================================================\n// Custom Song Library', start);
  assert.ok(start >= 0 && end > start, 'shared player volume helpers are missing');
  const elements = new Map([
    ['volSlider', { value: '' }], ['fpVolRange', { value: '' }],
    ['libraryVolRange', { value: '' }],
    ['libraryPreviewAudio', { volume: 1 }], ['volValue', { textContent: '' }],
  ]);
  const storage = new Map();
  const context = {
    audio: { volume: 1 },
    ytPlayer: { setVolume(value) { this.volume = value; } },
    volumeMuted: false,
    $: id => elements.get(id) || null,
    updateVolIcon() {},
    localStorage: {
      getItem: key => storage.get(key) || null,
      setItem: (key, value) => storage.set(key, value),
    },
  };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  assert.equal(context.audio.volume, 0.5, 'missing saved volume should default to 50%');
  context.setPlayerVolume(35);
  assert.equal(context.audio.volume, 0.35);
  assert.equal(context.ytPlayer.volume, 35);
  assert.equal(elements.get('volSlider').value, '35');
  assert.equal(elements.get('fpVolRange').value, '35');
  assert.equal(elements.get('libraryVolRange').value, '35');
  assert.equal(elements.get('libraryPreviewAudio').volume, 0.35);
  assert.equal(elements.get('volValue').textContent, '35%');
});

test('quiz options remain disabled until media becomes usable', () => {
  const start = appSource.indexOf('function setQuizMediaState(');
  const end = appSource.indexOf('function loadQuestion()', start);
  assert.ok(start >= 0 && end > start, 'quiz media state helper is missing');
  const options = [{ disabled: false }, { disabled: false }];
  const elements = new Map([
    ['playerStatus', { textContent: '', dataset: {}, className: '' }],
    ['playBtn', { disabled: false }],
    ['retryAudioBtn', { hidden: true }],
  ]);
  const context = {
    gameState: { mediaState: 'idle' },
    $: id => elements.get(id) || null,
    document: { querySelectorAll: () => options },
    clearTimeout() {},
  };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  context.setQuizMediaState('buffering', '正在缓冲');
  assert.deepEqual(options.map(x => x.disabled), [true, true]);
  context.setQuizMediaState('ready', '音频已就绪');
  assert.deepEqual(options.map(x => x.disabled), [false, false]);
});

test('quiz media timeout triggers generation-safe automatic recovery', () => {
  const start = appSource.indexOf('function setQuizMediaState(');
  const end = appSource.indexOf('function loadQuestion()', start);
  assert.ok(start >= 0 && end > start, 'quiz media timeout helpers are missing');
  let pending;
  let recovered = '';
  const context = {
    $: () => null,
    document: { querySelectorAll: () => [] },
    gameState: { fetchGeneration: 7 },
    setTimeout(fn) { pending = fn; return 1; },
    clearTimeout() {},
    recoverQuestionAudio(reason) { recovered = reason; },
  };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  context.armQuizMediaTimeout('播放启动超时', 1000);
  pending();
  assert.equal(recovered, '播放启动超时');
});

test('a solo question retains its original deadline across automatic retries', () => {
  const start = appSource.indexOf('function stopQuestionLoad()');
  const end = appSource.indexOf('function clearQuizMediaTimeout()', start);
  const timers = [];
  const context = {
    gameState: { mode: 'single' }, AbortController,
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {},
    skipUnplayableQuestion() { context.stopQuestionLoad(); },
  };
  vm.createContext(context);
  vm.runInContext(appSource.slice(start, end), context);
  context.startQuestionLoad();
  const signal = context.gameState.questionLoad.controller.signal;
  context.startQuestionLoad();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 15000);
  timers[0].fn();
  assert.equal(signal.aborted, true);
});

test('quiz UI exposes clear playback state and recovery controls', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
  assert.match(html, /id="playerStatus"[^>]*aria-live="polite"/);
  assert.match(html, /id="retryAudioBtn"/);
  assert.match(html, /失败时自动换源/);
  assert.match(html, /id="volValue"/);
  assert.match(css, /\.opt-btn:disabled/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion/);
});
