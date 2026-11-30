export function parseIndexId(input) {
    const value = String(input ?? '').trim();
    if (/^[1-9]\d*$/.test(value)) return value;
    try {
        const url = new URL(value);
        if (!['https:', 'http:'].includes(url.protocol) || !['bgm.tv', 'bangumi.tv', 'chii.in'].includes(url.hostname)) return null;
        return /^\/index\/([1-9]\d*)\/?$/.exec(url.pathname)?.[1] || null;
    } catch { return null; }
}

export async function fetchBangumiIndex(id, request = fetch) {
    if (parseIndexId(id) !== id || !id) throw new Error('请输入有效的 Bangumi 目录号或目录链接。');
    if (id === '75323') {
        try {
            const response = await request('index_75323.json', { signal: AbortSignal.timeout(5000) });
            const local = response.ok && await response.json();
            if (Array.isArray(local?.items) && local.items.length) return local.items;
        } catch { /* Fall back to the live index when the snapshot is unavailable. */ }
    }

    const subjects = new Map();
    for (let offset = 0; ; ) {
        const url = `https://api.bgm.tv/v0/indices/${id}/subjects?type=2&limit=50&offset=${offset}`;
        const response = await request(url, { signal: AbortSignal.timeout(20000) });
        if (response.status === 404) throw new Error('找不到这个 Bangumi 目录，请核对目录号。');
        if ([401, 403].includes(response.status)) throw new Error('无法访问这个 Bangumi 目录，请确认目录已公开。');
        if (response.status === 429) throw new Error('Bangumi 请求过于频繁，请稍后重试。');
        if (!response.ok) throw new Error(`Bangumi 暂时无法读取目录（HTTP ${response.status}）。`);
        const { data, total } = await response.json();
        if (!Array.isArray(data) || !Number.isSafeInteger(total) || total < 0 || (!data.length && offset < total))
            throw new Error('Bangumi 返回的目录不完整，请稍后重试。');
        for (const { id, name, name_cn, type } of data) {
            if (type === 2 && Number.isSafeInteger(id)) subjects.set(id, { id, name, name_cn });
        }
        offset += data.length;
        if (offset >= total) return [...subjects.values()];
    }
}
