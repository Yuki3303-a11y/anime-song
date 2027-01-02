// Metadata only. Never accept a fuzzy title hit as a theme match.
const api = 'https://api.bgm.tv/v0/';
export const fold = (value) =>
    String(value || '')
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[\p{P}\p{Z}\s]/gu, '');
export const subjectId = (value) =>
    Number(
        String(value)
            .trim()
            .match(
                /^(?:https?:\/\/(?:www\.)?(?:bgm\.tv|bangumi\.tv|chii\.in)\/subject\/|#)(\d{1,9})(?:[/?#].*)?$/i,
            )?.[1],
    ) || null;

async function json(url, body, signal) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (signal?.aborted) throw new Error('已取消');
    signal?.addEventListener('abort', cancel);
    const timer = setTimeout(cancel, 8500);
    try {
        const res = await fetch(url, {
            signal: controller.signal,
            credentials: 'omit',
            ...(body
                ? {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify(body),
                  }
                : {}),
        });
        if (!res.ok) throw new Error(String(res.status));
        const result = await res.json();
        if (result.errors?.length) throw new Error('查询失败');
        return result;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
    }
}

export async function searchBangumi(term, signal) {
    const id = subjectId(term);
    const entries = id
        ? [await json(api + 'subjects/' + id, null, signal)]
        : (
              await json(
                  api + 'search/subjects?limit=12',
                  { keyword: term.trim(), filter: { type: [2], nsfw: false } },
                  signal,
              )
          ).data;
    return entries
        .filter((s) => s.type === 2 && !s.nsfw && s.id && s.name)
        .map((s) => ({
            bangumiId: s.id,
            animeCN: s.name_cn || s.name,
            animeNative: s.name,
            date: s.date || '',
            platform: s.platform || '',
            coverImage: /^https:\/\//i.test(s.images?.common || '') ? s.images.common : '',
        }));
}

export function matchSeries(show, results) {
    const date = Date.parse(show.date);
    const matches = results.filter((m) => {
        if (
            !m.startDate?.day ||
            !m.startDate.month ||
            !m.startDate.year ||
            !fold(show.animeNative) ||
            fold(m.title?.native) !== fold(show.animeNative)
        )
            return false;
        const { year, month, day } = m.startDate;
        return Math.abs(Date.UTC(year, month - 1, day) - date) <= 7 * 86400000;
    });
    return matches.length === 1 ? matches[0].id : null;
}

export function themeCredits(themes) {
    const seen = new Set(),
        tracks = [];
    for (const { type, sequence, song } of themes) {
        const title = song?.title?.romaji?.trim();
        if (!title || !['OP', 'ED'].includes(type)) continue;
        const artist = [
            ...new Set(
                (song.staff || [])
                    .filter((person) => ['Performance', 'Featuring'].includes(person.role))
                    .map((person) => person.alias || person.artist?.name?.main)
                    .filter(Boolean),
            ),
        ].join('、');
        const key = [type, fold(title), fold(artist)].join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        tracks.push({ type, title, artist, themeSequence: sequence || 1 });
    }
    return tracks.sort((a, b) =>
        a.type === b.type ? a.themeSequence - b.themeSequence : a.type === 'OP' ? -1 : 1,
    );
}

export async function findThemes(show, signal) {
    const result = await json(
        'https://graphql.anilist.co',
        {
            query: 'query($s:String){Page(perPage:15){media(search:$s,type:ANIME){id title{native} startDate{year month day}}}}',
            variables: { s: show.animeNative },
        },
        signal,
    );
    const anilistId = matchSeries(show, result.data.Page.media);
    if (!anilistId) return { tracks: [] };
    const themes = await json(
        'https://graphql.animethemes.moe',
        {
            query: 'query($id:Int!){filterAnimeByExternalSite(site:ANILIST,id:[$id]){themes{type sequence song{title{romaji} staff{role alias artist{name{main}}}}}}}',
            variables: { id: anilistId },
        },
        signal,
    );
    const items = themes.data.filterAnimeByExternalSite;
    return { anilistId, tracks: items.length === 1 ? themeCredits(items[0].themes) : [] };
}
