import { animeKey, trackKey } from './library-tools.mjs?v=7';
import { uniqueChallengePool } from './audio-selection.mjs?v=10';
import { stats } from './bangumi-stats.mjs?v=1';

export function createRankCatalog(songs, watched, imported, cover = () => '') {
    const following = new Set(watched);
    const groups = new Map();
    const imports = new Set(imported.map(trackKey));
    const seen = new Set();
    for (const song of songs) {
        const key = trackKey(song);
        if (seen.has(key)) continue;
        seen.add(key);
        const id = animeKey(song);
        if (!groups.has(id)) {
            const [subject, heat, score, votes] = stats[song.anilistId] || [];
            const k = song.season || '';
            groups.set(id, {
                id,
                k,
                n: song.animeCN || song.anime,
                c: cover(song),
                w: following.has(id),
                year: k.slice(0, 4),
                month: 1 + (Number(k.slice(5)) - 1) / 3,
                subject,
                heat,
                score,
                votes,
                songs: [],
                imported: [],
            });
        }
        const group = groups.get(id);
        group.songs.push(song);
        if (imports.has(key)) group.imported.push(song);
    }
    return [...groups.values()];
}

export function rankedTracks(entry, state, manual = false) {
    const { source, tracks, seq } = state;
    const songs =
        manual || source.includes(0) || (source.includes(1) && entry.w)
            ? entry.songs
            : source.includes(3) && entry.songs[0].origin === 'personal'
              ? entry.songs
              : source.includes(2)
                ? entry.imported
                : [];
    const filtered = songs.filter((song) => !tracks || song.type === ['', 'OP', 'ED', 'IN'][tracks]);
    if (!seq) return filtered;
    return ['OP', 'ED'].flatMap((type) =>
        filtered
            .filter((song) => song.type === type)
            .sort(
                (a, b) =>
                    (a.themeSequence === 1 ? 0 : a.themeSequence || 1) -
                    (b.themeSequence === 1 ? 0 : b.themeSequence || 1),
            )
            .slice(0, 1),
    );
}

export function compareRank(a, b, method) {
    if (method === 2) return b.k.localeCompare(a.k) || (b.heat || 0) - (a.heat || 0);
    const score = method === 1 ? b.score - a.score || b.votes - a.votes : 0;
    return score || b.heat - a.heat || a.subject - b.subject;
}

export function rankCatalog(catalog, state) {
    const { method, scope, start, end, months, n } = state;
    const groups = new Map();
    let missing = 0;
    for (const entry of catalog) {
        if (entry.year && (entry.year < start || entry.year > end)) continue;
        if (!months.includes(0) && !months.includes(entry.month)) continue;
        const t = rankedTracks(entry, state);
        if (!t.length) continue;
        if ((method !== 2 && !entry.subject) || (method === 1 && (!entry.votes || !entry.score))) {
            missing++;
            continue;
        }
        if (method === 1 && entry.votes < (state.minVotes || 0)) continue;
        const key = method === 2 ? 'all' : ['all', entry.year, entry.k][scope];
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ ...entry, t });
    }
    const base = [...groups.keys()]
        .sort()
        .reverse()
        .flatMap((key) =>
            groups
                .get(key)
                .sort((a, b) => compareRank(a, b, method))
                .slice(0, method === 2 ? Infinity : n),
        );
    return { base, missing };
}

// Apply exceptions after the cutoff. Removing #2 must not promote #11 to a top ten.
export function refineCatalog(catalog, base, state) {
    const added = new Set(state.added);
    const excluded = new Set(state.excluded);
    const byId = new Map(catalog.map((a) => [a.id, a]));
    const manual = [...added]
        .reverse()
        .map((id) => byId.get(id))
        .filter(Boolean)
        .map((a) => ({ ...a, t: rankedTracks(a, state, true) }))
        .filter((a) => a.t.length);
    const rows = [...manual, ...base.filter((a) => !excluded.has(a.id) && !added.has(a.id))];
    return { rows, songs: uniqueChallengePool(rows.flatMap((a) => a.t)), manualCount: manual.length };
}

export function rankedSongs(catalog, state) {
    return refineCatalog(catalog, rankCatalog(catalog, state).base, state).songs;
}
