import test from 'node:test';
import assert from 'node:assert/strict';
import { createAudioPrefetch, preparationBudget, prioritizePrepared } from '../audio-prefetch.mjs';
import { createQuizBuffer } from '../quiz-buffer.mjs';

const tick = () => new Promise(resolve => setTimeout(resolve, 8));

test('a sliding window preserves overlapping work and bounds background concurrency', async () => {
    const begun = [], finish = new Map();
    const queue = createAudioPrefetch((id, signal) => new Promise(resolve => {
        begun.push(id);
        finish.set(id, () => resolve(signal.aborted ? null : id));
    }));
    const plan = ids => queue.plan(ids.map(i => [i, i]), 2);
    plan([1, 2, 3]);
    await tick();
    assert.deepEqual(begun, [1, 2]);
    finish.get(2)();
    await tick();
    assert.equal(queue.peek(2), 2);
    assert.equal(await queue.take(2), 2);
    plan([1, 3, 4]);
    await tick();
    assert.deepEqual(begun, [1, 2, 3]);
    finish.get(1)();
    await tick();
    assert.equal(await queue.take(1), 1);
    assert.deepEqual(begun, [1, 2, 3, 4]);
    finish.get(3)();
    finish.get(4)();
    queue.cancel(true);
    await tick();
    assert.equal(queue.peek(3), undefined);
});

test('a taken lookup follows its question signal and cannot revive a skipped question', async () => {
    let finish, signal;
    const queue = createAudioPrefetch((_, s) => new Promise(resolve => { signal = s; finish = resolve; }));
    queue.plan([['A', 1]]);
    const owner = new AbortController();
    const live = queue.take('A', owner.signal);
    await tick();
    owner.abort();
    assert.ok(signal.aborted);
    finish('stale');
    assert.equal(await live, null);
});

test('a round change suppresses late callbacks even when the same song occurs in both rounds', async () => {
    let old, notifications = 0;
    const queue = createAudioPrefetch(value => value === 'old'
        ? new Promise(resolve => { old = resolve; }) : value, 0, () => notifications++);
    queue.plan([['song', 'old']]);
    await tick();
    queue.cancel(true);
    queue.plan([['song', 'new']]);
    await tick();
    const previous = notifications;
    old('stale');
    await tick();
    assert.equal(queue.peek('song'), 'new');
    assert.equal(notifications, previous);
});

test('mobile, slow networks and data saver reduce work', () => {
    assert.equal(preparationBudget({}, false).depth, 3);
    assert.equal(preparationBudget({}, true).depth, 2);
    assert.equal(preparationBudget({ effectiveType: '3g' }, false).depth, 1);
    assert.equal(preparationBudget({ saveData: true }, false).depth, 0);
});

test('slow questions yield once without changing the draw or a PK room', () => {
    const state = { playlist: ['done', 'slow', 'ready', 'other'], questionIndex: 1,
        deferred: new Set(), mode: 'pk', audioPrefetch: { peek: song => song !== 'slow' } };
    const choose = () => prioritizePrepared(state, (_, ready) => ready);
    choose();
    assert.equal(state.playlist[1], 'slow');
    state.mode = 'single';
    choose();
    state.questionIndex++;
    choose();
    assert.deepEqual(state.playlist, ['done', 'ready', 'slow', 'other']);
});

function player() {
    return {
        paused: false, src: '', volume: 0.45, muted: false,
        pause() { this.paused = true; }, load() {}, getAttribute(key) { return this[key]; },
        removeAttribute(key) { delete this[key]; }, replaceWith(other) { this.replaced = other; }
    };
}

test('a local swap checks identity and transfers volume and events exactly once', () => {
    const live = player(), spare = player();
    const buffer = createQuizBuffer(() => spare);
    const song = {}, result = { source: 'local', url: 'blob:first' };
    live.oncanplay = () => {};
    live.volume = .18;
    const handler = live.oncanplay;
    buffer.prime(song, result);
    assert.equal(spare.src, result.url);
    assert.equal(buffer.activate(live, {}, result), null);
    buffer.prime(song, result);
    assert.equal(buffer.activate(live, song, result), spare);
    assert.equal(spare.volume, .18);
    assert.equal(spare.oncanplay, handler);
    assert.ok(live.paused && !live.oncanplay && !live.src);
    buffer.prime(song, { source: 'youtube', url: 'yt:id' });
    assert.ok(!live.src);
    buffer.prime(song, result);
    buffer.clear();
    assert.ok(!live.src);
});

for (const source of ['itunes', 'bilibili']) {
    test(source + ' uses the browser metadata buffer without playing, switching only to the selected recording', () => {
        const live = player(), spare = player(), song = {};
        let starts = 0;
        Object.defineProperty(spare, 'src', { set(value) { this.url = value; starts++; }, get() { return this.url; }, configurable: true });
        const result = { source, url: 'https://preview.test/fixture' };
        const buffer = createQuizBuffer(() => spare);
        buffer.prime(song, result);
        buffer.prime(song, result);
        assert.equal(starts, 1);
        assert.equal(spare.preload, 'metadata');
        assert.equal(buffer.activate(live, song, result), spare);
        assert.equal(spare.preload, 'auto');
        assert.ok(live.paused);
        assert.equal(starts, 1);
    });
}

test('skip remote standby in data saver, on 2G and for embeds, and fall back on stale or failed media', () => {
    const song = {}, result = { source: 'itunes', url: 'https://preview.test/a' };
    const live = player(), spare = player(), buffer = createQuizBuffer(() => spare);
    for (const network of [{ saveData: true }, { effectiveType: '2g' }]) {
        buffer.prime(song, result, network);
        assert.ok(!spare.src);
    }
    buffer.prime(song, { source: 'youtube', url: 'yt:fixture' });
    assert.ok(!spare.src);
    buffer.prime(song, result);
    assert.equal(buffer.activate(live, song, { ...result, url: 'https://preview.test/b' }), null);
    buffer.prime(song, result);
    spare.error = { code: 4 };
    assert.equal(buffer.activate(live, song, result), null);
    assert.ok(!spare.src && !live.replaced);
});

test('finished lookup releases unresolved competitors without losing the accepted result', async () => {
    let aborted = false;
    const queue = createAudioPrefetch(async (value, signal) => {
        signal.addEventListener('abort', () => { aborted = true; });
        return value;
    });
    queue.schedule(1, 'selected');
    await tick();
    assert.ok(aborted);
    assert.equal(await queue.take(1), 'selected');
});
