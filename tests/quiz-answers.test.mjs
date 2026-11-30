import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as answers from '../quiz-answers.mjs';

const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const legacy = { anime: '天使的心跳', animeNative: 'Angel Beats!', anilistId: 6547, bangumiId: 1851 };
const seasonal = { anime: 'Angel Beats!', animeCN: '天使的心跳！', anilistId: 6547, bangumiId: 1851 };
const pool = [legacy, seasonal, { anime: '旧译名', bangumiId: 1851 }, { anime: ' ANGEL BEATS ' },
    { anime: '另一部', anilistId: 1 }, { anime: '另一译名', anilistId: 1 },
    { anime: '另一部 第二季', anilistId: 2 }, { anime: '你的名字。' }];
const label = song => song.animeCN || song.anime;

for (const mode of ['single', 'pk']) test(mode + ': same anime cannot appear as a wrong answer or as two distractors', () => {
    const ctx = { ...answers, gameState: { mode, activePool: pool }, SONGS: pool, ANIME_QUESTION_CONTEXT: {}, shuffle: x => x, animeLabel: label };
    vm.runInNewContext(app.slice(app.indexOf('function buildWrongOptions('), app.indexOf('function renderOptions(')), ctx);
    for (const song of [seasonal, legacy]) {
        assert.deepEqual(Array.from(ctx.buildWrongOptions(song, 'anime')), ['另一部', '另一部 第二季', '你的名字。']);
    }
});
test('answer equivalence is scoped to the quiz pool and keeps sequel numbers distinct', () => {
    const key = answers.animeAnswerKeyFor(pool);
    assert.equal(key('天使的心跳！'), key('天使的心跳'));
    assert.equal(key('旧译名'), key('Angel Beats!'));
    assert.notEqual(key('另一部'), key('另一部 第二季'));
});

test('grading and result badges accept the Angel Beats alias only in anime mode', () => {
    const ctx = { ...answers, gameState: { mode: 'single', activePool: pool, guessType: 'anime' } };
    vm.runInNewContext(app.slice(app.indexOf('function matchesQuizAnswer('), app.indexOf('function handleAnswer(')), ctx);
    assert.equal(ctx.matchesQuizAnswer('天使的心跳', '天使的心跳！', 'anime'), true);
    assert.equal(ctx.matchesQuizAnswer('旧译名', '天使的心跳！', 'anime'), true);
    assert.equal(ctx.matchesQuizAnswer('另一部 第二季', '另一部', 'anime'), false);
    assert.equal(ctx.matchesQuizAnswer('天使的心跳', '天使的心跳！', 'song'), false);
    const button = { textContent: '天使的心跳', dataset: {}, classList: { add() {} }, setAttribute() {} };
    ctx.markAnswerOption(button, '天使的心跳！', true, 'anime');
    assert.equal(button.dataset.answerMark, '正确答案 · 你选的');
});
