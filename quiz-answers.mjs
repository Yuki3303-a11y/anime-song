// Only used for quiz choices. Keep the catalog spelling and saved library keys intact.
const poolIndexes = new WeakMap();
function titleKey(title) {
    const text = String(title || '').normalize('NFKC').trim().toLowerCase();
    return 'title:' + (text.replace(/[\s\p{P}]+/gu, '') || text);
}

export function animeAnswerKeyFor(pool) {
    if (poolIndexes.has(pool)) return poolIndexes.get(pool);
    const parents = new Map();
    function root(key) {
        while (parents.has(key)) {
            const parent = parents.get(key);
            if (parents.has(parent)) parents.set(key, parents.get(parent));
            key = parent;
        }
        return key;
    }
    for (const song of pool) {
        const keys = [song.animeCN, song.anime, song.animeNative].filter(Boolean).map(titleKey);
        if (!keys.length) continue;
        if (song.anilistId) keys.push('anilist:' + song.anilistId);
        if (song.bangumiId) keys.push('bangumi:' + song.bangumiId);
        const first = root(keys[0]);
        for (const key of keys.slice(1)) {
            const other = root(key);
            if (other !== first) parents.set(other, first);
        }
    }
    const lookup = title => root(titleKey(title));
    poolIndexes.set(pool, lookup);
    return lookup;
}
