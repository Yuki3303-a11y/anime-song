// node scripts/build-bangumi-stats.mjs path/to/subject.jsonlines YYYY-MM-DD
import { createInterface } from 'node:readline';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { buildQuarterCatalog } from '../library-navigation.mjs';

const [file, date] = process.argv.slice(2);
if (!file || !/^\d{4}-\d\d-\d\d$/.test(date)) throw new Error('请指定 subject.jsonlines 和归档日期 YYYY-MM-DD');
const root = (path) => new URL('../' + path, import.meta.url);
const load = (path) => import('data:text/javascript;base64,' + readFileSync(root(path)).toString('base64'));
const catalog = buildQuarterCatalog(
    (await load('songs.js')).SONGS,
    (await load('seasonal-pools.js')).SEASONAL_POOLS,
);
const manifest = JSON.parse(readFileSync(root('candidates/season-archive-manifest.json')));
const fallback = new Map(
    Object.values(manifest.seasons).flatMap((v) => v.selected.map((a) => [a.anilistId, a.bangumiId])),
);
// Reviewed exceptions: Digimon Adventure TV, not the short film, and 転生重騎士.
const overrides = new Map([
    [552, 3128],
    [180136, 511177],
]);
const subjects = new Map();
for (const song of Object.values(catalog).flat()) {
    const id = song.anilistId;
    const subject = overrides.get(id) || song.bangumiId || fallback.get(id);
    if (!id || !subject) throw new Error('缺少映射 ' + song.anime);
    if (subjects.has(id) && subjects.get(id) !== subject) throw new Error('映射冲突 ' + id);
    subjects.set(id, subject);
}
const wanted = new Map([...subjects].map(([id, bgm]) => [bgm, id]));
if (wanted.size !== subjects.size) throw new Error('不同作品引用同一 Bangumi 条目');
const stats = {};
for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    const item = JSON.parse(line);
    if (item.type !== 2 || !wanted.has(item.id)) continue;
    const counts = ['wish', 'done', 'doing', 'on_hold', 'dropped'].map((k) => item.favorite[k]);
    const votes = Object.values(item.score_details);
    if (
        ![...counts, ...votes].every((n) => Number.isSafeInteger(n) && n >= 0) ||
        !Number.isFinite(item.score) ||
        item.score < 0 ||
        item.score > 10
    )
        throw new Error('统计异常 ' + item.id);
    const sum = (values) => values.reduce((a, b) => a + b, 0);
    stats[wanted.get(item.id)] = [item.id, sum(counts), item.score, sum(votes)];
}
const missing = [...subjects.keys()].filter((id) => !stats[id]);
if (missing.length) throw new Error('归档未匹配 AniList ID ' + missing.join(','));
const rows = Object.entries(stats).map(([id, values]) => '    ' + id + ': ' + JSON.stringify(values));
writeFileSync(
    root('bangumi-stats.mjs'),
    [
        '// https://github.com/bangumi/Archive — subject.jsonlines, anime only.',
        '// AniList ID: [Bangumi subject ID, total favorites, score, vote count]',
        "export const statsDate = '" + date + "';",
        'export const stats = {',
        rows.join(',\n'),
        '};',
        '',
    ].join('\n'),
);
console.log(date, rows.length, '部番剧，已核对 ID 唯一性和统计字段');
