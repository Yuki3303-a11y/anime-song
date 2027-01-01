import { trackKey } from './library-tools.mjs';
import { uniqueChallengePool } from './audio-selection.mjs';
import { LIBRARY_PRESETS } from './library-presets.mjs';
import { animeAnswerKeyFor } from './quiz-answers.mjs';

export const PK_COUNT = 10;

// A zero preserves skipped slots. Only send positions in the shared choices.
export function encodePKReview(choices, history) {
    const picks = Array(PK_COUNT).fill(0);
    for (const { questionIndex, selected } of history) {
        picks[questionIndex] = choices[questionIndex].indexOf(selected) + 1;
    }
    return picks.join('');
}

export function decodePKReview(review, round, choices, playlist) {
    if (review?.round !== round || typeof review.picks !== 'string' || !/^[0-4]{10}$/.test(review.picks)) return null;
    return playlist.map((song, index) => {
        const picked = choices[index][Number(review.picks[index]) - 1];
        const result = !picked ? 'skip' : picked === (song.animeCN || song.anime) ? 'correct' : 'wrong';
        return { picked, result };
    });
}

// The room and ordered playlist are shared. A per-question shuffle is independent
// of device timing, local filters, retries and skipped questions on either side.
export function buildPKChoices({ playlist, options }, roomId) {
    const answerKey = animeAnswerKeyFor(options);
    const titles = new Map();
    for (const song of options) {
        const title = song.animeCN || song.anime;
        const key = answerKey(title);
        if (title && (!titles.has(key) || title < titles.get(key))) titles.set(key, title);
    }
    const keys = [...titles.keys()].sort();
    const seed = [roomId, ...playlist.map(trackKey)].join('\n');
    return playlist.map((song, index) => {
        const answer = song.animeCN || song.anime;
        const correct = answerKey(answer);
        let state = 2166136261;
        for (const char of seed + ':' + index) state = Math.imul(state ^ char.codePointAt(0), 16777619);
        const pick = n => {
            state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
            return Math.floor(state / 4294967296 * n);
        };
        const candidates = keys.filter(key => key !== correct);
        const choices = [];
        for (let i = 0; i < 3; i++) choices.push(titles.get(candidates.splice(pick(candidates.length), 1)[0]));
        choices.splice(pick(4), 0, answer);
        return choices;
    });
}

export function matchPKIndex(subjects, songs) {
    const ids = new Set(subjects.map(subject => Number(subject.id)).filter(id => Number.isSafeInteger(id) && id > 0));
    const matches = songs.filter(song => ids.has(Number(song.bangumiId)) && ['OP', 'ED'].includes(song.type));
    const matched = new Set(matches.map(song => Number(song.bangumiId))).size;
    return { songs: uniqueChallengePool(matches), matched, missing: ids.size - matched };
}

// The shared catalog is authoritative. Never send an imported URL or trust
// one from a room. Keep the original numeric slots for pre-v88 rooms.
export function createPKLibrary(legacy, catalog, presets) {
    const all = Object.values(catalog).flat();
    const byKey = new Map(all.map(song => [trackKey(song), song]));
    const pools = new Map();
    function add(id, label, songs) {
        pools.set(id, { id, label, songs: uniqueChallengePool(songs) });
    }
    add('legacy', '经典曲库', legacy.filter(Boolean));
    add('all', '全部歌曲', all);
    for (const { id, label } of LIBRARY_PRESETS) add('preset:' + id, label, presets[id]);
    const years = new Map();
    for (const [key, songs] of Object.entries(catalog)) {
        const [year, month] = key.split('-');
        add('season:' + key, year + ' 年 ' + Number(month) + ' 月', songs);
        if (!years.has(year)) years.set(year, []);
        years.get(year).push(...songs);
    }
    for (const [year, songs] of years) add('year:' + year, year + ' 年全年', songs);

    function current(filtered) {
        const matched = filtered.map(song => byKey.get(trackKey(song))).filter(Boolean);
        const songs = uniqueChallengePool(matched);
        return { id: 'current:' + songs.length, label: '房主自选', songs, excluded: filtered.length - matched.length };
    }

    function draw(pool, pick) {
        if (!pool || pool.songs.length < PK_COUNT) return null;
        const playlist = pick(pool.songs, PK_COUNT);
        return { pool: pool.id, questions: playlist.map(song => pool.id === 'legacy' ? legacy.indexOf(song) : trackKey(song)) };
    }

    function resolve({ pool = 'legacy', questions }) {
        if (!Array.isArray(questions) || questions.length !== PK_COUNT) return null;
        const shared = pools.get(pool);
        const count = shared?.songs.length ?? Number(/^current:([1-9]\d{1,3})$/.exec(pool)?.[1]);
        if (!Number.isInteger(count) || count < PK_COUNT || count > all.length && !shared) return null;
        const playlist = Array.from(questions, key => pool === 'legacy'
            ? (Number.isInteger(key) ? legacy[key] : null) : byKey.get(key));
        if (playlist.some(song => !song || (shared && !shared.songs.includes(song))) ||
            uniqueChallengePool(playlist).length !== PK_COUNT) return null;
        // Personal selections are private. Use only the drawn works for distractors
        // unless there are too few distinct answers to make a four-choice question.
        let options = shared?.songs ?? playlist;
        const title = animeAnswerKeyFor(options);
        if (new Set(options.map(song => title(song.animeCN || song.anime))).size < 4) options = all;
        return { id: pool, label: shared?.label ?? '房主自选', count, playlist, options };
    }

    return { pools, current, draw, resolve };
}

export function changeWaitingPool(room, uid, selection) {
    if (room?.status !== 'waiting' || room.host !== uid || !selection) return;
    return { ...room, pool: selection.pool, questions: selection.questions };
}

export function canRematch(room, uid, round) {
    return room?.status === 'playing' && room.host === uid && !!room.guest &&
        (room.round ?? 1) === round &&
        [room.host, room.guest].every(id => room.finished?.[id] === true && room.rematch?.[id] === true);
}

// Prepare the draw once. Firebase can rerun the transaction after concurrent updates.
export function makeRematchDraw(library, pool, previous, pick) {
    if (!pool || pool.id !== previous.id) return null;
    const used = new Set(previous.playlist.map(trackKey));
    const fresh = pool.songs.filter(song => !used.has(trackKey(song)));
    const songs = fresh.length >= PK_COUNT ? fresh : [...fresh, ...previous.playlist];
    return library.draw({ ...pool, songs }, (available, count) => {
        const playlist = fresh.length >= count ? pick(available, count) :
            pick([...fresh, ...pick(previous.playlist, count - fresh.length)], count);
        if (playlist.length > 1 && playlist[0] === previous.playlist.at(-1)) {
            [playlist[0], playlist[1]] = [playlist[1], playlist[0]];
        }
        return playlist;
    });
}

export function restartPKRoom(room, uid, round, draw) {
    if (!canRematch(room, uid, round) || !draw || draw.pool !== (room.pool ?? 'legacy')) return;
    return {
        ...room, round: round + 1, questions: draw.questions,
        scores: { [room.host]: 0, [room.guest]: 0 }, finished: null, rematch: null
    };
}
