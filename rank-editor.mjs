import { rankCatalog, refineCatalog, rankedTracks } from './library-ranking.mjs?v=3';
import { statsDate } from './bangumi-stats.mjs?v=1';

import { setupPersonal } from './personal-editor.mjs?v=1';
import { subjectId } from './personal-metadata.mjs?v=1';

const template = /* HTML */ `<dialog id="editor" aria-label="曲库筛选">
        <div class="layout">
            <section class="form">
                <div class="between">
                    <h1>
                        曲库筛选<span class="flower" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
                    </h1>
                    <div class="items">
                        <button id="reset" class="plain">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                                <path d="M3 11a9 9 0 1 1 2 7M3 4v7h7" /></svg
                            >重置筛选</button
                        ><button class="close" id="exit" aria-label="关闭，不应用">×</button>
                    </div>
                </div>
                <div class="filters">
                    <div class="row">
                        <span class="label">曲库来源</span>
                        <div class="field" id="source" aria-label="曲库来源"></div>
                        <small id="srcnote"></small>
                    </div>
                    <div class="row">
                        <span class="label">播出时间</span>
                        <div id="time" class="field" aria-label="播出时间"></div>
                        <small id="periodLabel"></small>
                        <div id="customTime" class="secondary" hidden>
                            <div class="field" id="years">
                                <select id="start" aria-label="起始年份"></select
                                >至<select id="end" aria-label="结束年份"></select>
                            </div>
                            <div id="months" class="field" aria-label="播出季度，可多选"></div>
                        </div>
                    </div>
                    <div class="row">
                        <span class="label">榜单筛选</span>
                        <div class="field" id="method" aria-label="榜单筛选"></div>
                        <button id="about" class="plain" aria-label="查看 Bangumi 排名依据">排名依据 ⓘ</button>
                        <div id="limitRow" class="secondary" hidden>
                            <div class="field">
                                <select id="scope" aria-label="排名范围">
                                    <option value="0">整个范围</option>
                                    <option value="1">每年</option>
                                    <option value="2">每季度</option>
                                </select>
                                <label for="limit" id="topLabel"></label
                                ><input
                                    id="limit"
                                    aria-label="取前几部"
                                    type="number"
                                    min="1"
                                    max="5000"
                                    value="10"
                                    inputmode="numeric"
                                />部
                            </div>
                            <div class="field" id="shortcuts" aria-label="快捷数量"></div>
                            <label id="voteFilter"
                                >评分人数<select id="minVotes">
                                    <option value="0">不限</option>
                                    <option value="100">至少 100 人</option>
                                    <option value="500">至少 500 人</option>
                                    <option value="1000">至少 1,000 人</option>
                                    <option value="5000">至少 5,000 人</option>
                                    <option value="10000">至少 10,000 人</option>
                                </select></label
                            >
                        </div>
                    </div>
                    <div class="row">
                        <span class="label">歌曲范围</span>
                        <div class="field" id="tracks" aria-label="歌曲范围"></div>
                    </div>
                </div>
                <div id="notice"><span id="sentence"></span><small id="warnings"></small></div>
            </section>
            <section class="preview">
                <div class="tools" id="tools">
                    <div class="edits">
                        <h2>入选番剧</h2>
                        <div id="views" role="group" aria-label="查看手动调整" hidden>
                            <button id="allRows">全部入选</button><button id="addedRows">手动添加</button
                            ><button id="excludedRows">已移除</button>
                        </div>
                    </div>
                    <div class="items" id="editButtons">
                        <button class="plain" id="undo">撤销</button>
                        <button class="plain" id="clear">清空手动调整</button>
                    </div>
                    <div class="turn">
                        <button id="prev" aria-label="上一页">
                            <svg viewBox="0 0 20 20"><path d="M13 3 6 10l7 7" /></svg></button
                        ><span id="pages"></span
                        ><button id="next" aria-label="下一页">
                            <svg viewBox="0 0 20 20"><path d="m7 3 7 7-7 7" /></svg>
                        </button>
                    </div>
                </div>
                <div id="grid"></div>
                <p id="empty" hidden>没有入选番剧，点「＋」手动添加，或放宽上方条件。</p>
            </section>
        </div>
        <footer>
            <div class="numbers" role="status">
                <span>可出题</span><b id="count"></b>部番剧<i></i><b id="total"></b>首歌曲
            </div>
            <div class="items">
                <button id="list">查看曲目</button
                ><button class="primary" id="apply">应用曲库<span>　→</span></button>
            </div>
        </footer>
    </dialog>
    <dialog id="modal">
        <div class="between">
            <h3 id="title"></h3>
            <button class="close" aria-label="关闭">✕</button>
        </div>
        <div id="details"></div>
    </dialog>

    <dialog class="picker" id="picker" aria-labelledby="pickerTitle">
        <div class="between">
            <h3 id="pickerTitle">添加番剧</h3>
            <button class="close" id="cancel" aria-label="取消添加">✕</button>
        </div>
        <div class="search">
            <input
                type="search"
                id="query"
                placeholder="搜索全库番名、年份或歌曲…"
                autocomplete="off"
                aria-label="搜索全库番剧"
                autofocus
            />
            <button id="online">搜索 Bangumi</button>
        </div>
        <div class="items" id="personalTools">
            <button id="local">本地曲库</button><button id="manage">个人曲库</button>
            <button id="manual">＋ 手动补充</button>
        </div>
        <div class="muted" id="help" role="status"></div>
        <div id="available"></div>
        <div class="between">
            <span id="matches" class="muted"></span><button class="primary" id="confirm">添加</button>
        </div>
    </dialog>`;
export function openRankEditor({ data, saved, apply, pk = false, personal, reloadCatalog }) {
    const host = document.createElement('div');
    host.id = 'rankEditor';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = template;
    const $ = (id) => root.getElementById(id);
    $('online').hidden = $('personalTools').hidden = !personal;
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = new URL('./rank-editor.css?v=3', import.meta.url).href;
    const editor = $('editor');
    root.append(style);
    document.body.append(host);
    host.addEventListener('keydown', (event) => event.stopPropagation());
    $('exit').onclick = () => editor.close();
    const loaded = () => {
        if (host.isConnected) editor.showModal();
    };
    style.onload = loaded;
    style.onerror = () => {
        window.removeEventListener('resize', resize);
        host.remove();
        alert('曲库样式加载失败，请刷新后重试。');
    };
    const years = [];
    function updateYears() {
        const all = [...data.map((a) => a.year), saved?.start, saved?.end, ...years];
        years.splice(0, years.length, ...new Set(all.filter((y) => /^\d{4}$/.test(y))));
        years.sort().reverse();
        for (const id of ['start', 'end']) $(id).replaceChildren(...years.map((y) => new Option(y + ' 年', y)));
    }
    updateYears();
    const latest = data
        .filter((a) => a.songs[0].origin !== 'personal')
        .map((a) => a.k)
        .filter((k) => /^\d{4}-(01|04|07|10)$/.test(k))
        .sort()
        .at(-1);
    const latestYear = latest.slice(0, 4),
        latestMonth = Number(latest.slice(5));
    const now = new Date();
    const isCurrent =
        Number(latestYear) === now.getFullYear() && latestMonth === 1 + 3 * Math.floor(now.getMonth() / 3);
    const recentYear = String(+latestYear - 4);
    const initial = () => ({
        preset: -1,
        source: [0],
        start: years.at(-1),
        end: years[0],
        months: [0],
        method: 2,
        scope: 0,
        n: 10,
        tracks: 0,
        seq: 0,
        minVotes: 0,
    });
    let state = { ...initial(), ...saved, preset: -1 },
        page = 0,
        rows = [],
        songs = [];
    if (!personal && state.source.includes(3)) {
        state.source = state.source.filter((i) => i !== 3);
        if (!state.source.length) state.source = [0];
    }
    const times = [
        { start: years.at(-1), end: years[0], months: [0] },
        { start: latestYear, end: latestYear, months: [(latestMonth + 2) / 3] },
        { start: recentYear, end: latestYear, months: [0] },
    ];
    const custom = 3;
    let period = times.findIndex(
        (t) => t.start === state.start && t.end === state.end && String(t.months) === String(state.months),
    );
    if (period < 0) period = custom;
    let customPeriod;
    const choices = {
        source: ['全部番剧', '我的追番', 'Bangumi 导入', ...(personal ? ['个人添加'] : [])],
        time: ['全部时间', isCurrent ? '当季新番' : '最新一季', '近五年', '自定义'],
        months: ['全年', '1 月', '4 月', '7 月', '10 月'],
        method: ['热度榜', '评分榜', '不限'],
        tracks: ['全部歌曲', '仅 OP', '仅 ED'],
    };
    const extras = [
        { tracks: 1, seq: 1, label: '首支 OP' },
        { tracks: 2, seq: 1, label: '首支 ED' },
        { tracks: 0, seq: 1, label: '首支 OP + ED' },
        { tracks: 3, seq: 0, label: '仅插曲' },
    ];
    function select(k, i) {
        if (k === 'time') {
            if (period === custom) customPeriod = { start: state.start, end: state.end, months: state.months };
            period = i;
            Object.assign(state, i === custom ? customPeriod : times[i]);
        } else if (k === 'months' || k === 'source') {
            const old = state[k].filter(Boolean);
            const next = old.includes(i) ? old.filter((v) => v !== i) : [...old, i];
            state[k] = !i || !next.length || (k === 'months' && next.length === 4) ? [0] : next.sort();
        } else if (k === 'tracks') {
            state.tracks = i;
            state.seq = 0;
        } else state[k] = i;
        update();
    }
    for (const [k, labels] of Object.entries(choices)) {
        $(k).setAttribute('role', 'group');
        const keys = k === 'method' ? [2, 0, 1] : labels.map((_, i) => i);
        for (const i of keys) {
            const button = el('button', '', labels[i]);
            button.dataset.value = i;
            if (k === 'time' && i === custom) button.setAttribute('aria-controls', 'customTime');
            button.onclick = () => select(k, i);
            $(k).append(button);
        }
    }
    const more = el('select', '', '');
    more.id = 'more';
    more.setAttribute('aria-label', '更多歌曲范围');
    more.add(new Option('更多', ''));
    more.options[0].disabled = true;
    extras.forEach((item, i) => more.add(new Option(item.label, String(i))));
    more.onchange = () => {
        const { tracks, seq } = extras[Number(more.value)];
        Object.assign(state, { tracks, seq });
        update();
    };
    $('tracks').append(more);
    for (const n of [10, 20, 30, 50, 100]) {
        const button = el('button', '', String(n));
        button.onclick = () => {
            state.n = n;
            update();
        };
        $('shortcuts').append(button);
    }
    $('scope').onchange = () => {
        state.scope = Number($('scope').value);
        update();
    };
    $('minVotes').onchange = () => {
        state.minVotes = Number($('minVotes').value);
        update();
    };
    $('about').onclick = () => {
        details('排名依据', []);
        for (const text of [
            '数据来自 Bangumi 官方归档（' + statsDate + '），只在符合筛选条件的库内番剧中排名。',
            '热度按想看、看过、在看、搁置和抛弃的人数合计。评分采用原始分数，同分时先比较评分人数，再比较收藏数。',
            '先按番剧取前几名，再应用手动调整。点封面可查看数据和原始条目。首支指曲库中最早收录的主题曲序号。',
        ])
            $('details').append(el('p', '', text));
    };
    function indexCatalog() {
        for (const a of data) {
            a.text = [a.n, a.k, a.songs[0].animeNative, ...a.songs.flatMap((t) => [t.titleCN, t.title])]
                .join(' ')
                .normalize('NFKC')
                .toLowerCase();
        }
    }
    indexCatalog();
    function update() {
        const s = state;
        const singleYear = s.start === s.end;
        const singleQuarter = singleYear && s.months.length === 1 && s.months[0] !== 0;
        const extra = extras.findIndex((e) => e.tracks === s.tracks && e.seq === s.seq);
        for (const key of Object.keys(choices)) {
            const selected = key === 'time' ? period : key === 'tracks' && extra !== -1 ? -1 : s[key];
            for (const button of $(key).querySelectorAll('button')) {
                const i = Number(button.dataset.value);
                const active = Array.isArray(selected) ? selected.includes(i) : selected === i;
                button.setAttribute('aria-pressed', String(active));
                if (button.hasAttribute('aria-controls')) button.setAttribute('aria-expanded', String(active));
            }
        }
        more.value = extra < 0 ? '' : String(extra);
        more.classList.toggle('active', extra >= 0);
        $('customTime').hidden = period !== custom;
        $('start').value = s.start;
        $('end').value = s.end;
        $('periodLabel').textContent =
            period === 1
                ? latestYear + ' 年 ' + latestMonth + ' 月番'
                : period === 2
                  ? recentYear + ' — ' + latestYear + ' 年'
                  : '';
        $('srcnote').textContent = s.source.includes(0)
            ? '可合并多个来源'
            : s.source
                  .map((i) =>
                      i === 1
                          ? '已追 ' + data.filter((a) => a.w).length + ' 部'
                          : i === 3
                            ? '个人 ' + data.filter((a) => a.songs[0].origin === 'personal').length + ' 部'
                            : '已导入 ' + data.filter((a) => a.imported.length).length + ' 部',
                  )
                  .join(' ＋ ');
        $('limitRow').hidden = s.method === 2;
        $('scope').hidden = singleQuarter;
        $('scope').options[1].hidden = singleYear;
        const scope = singleQuarter || (singleYear && s.scope === 1) ? 0 : s.scope;
        $('scope').value = scope;
        $('topLabel').textContent = s.method === 1 ? '取评分前' : '取热度前';
        if (root.activeElement !== $('limit')) $('limit').value = s.n;
        for (const b of $('shortcuts').children) b.setAttribute('aria-pressed', String(+b.textContent === s.n));
        $('voteFilter').hidden = s.method !== 1;
        $('minVotes').value = s.minVotes;
        const result = rankCatalog(data, s);
        base = result.base;
        const yearLabel = (singleYear ? s.start : s.start + '—' + s.end) + ' 年';
        const months = s.months.map((m) => 3 * m - 2).join('、');
        const time =
            period === 0
                ? ''
                : yearLabel +
                  (s.months.includes(0) ? '' : (singleYear ? ' ' : '间每年 ') + months + ' 月') +
                  '播出的';
        const source =
            s.source.length > 1
                ? '所选来源的番剧'
                : ['番剧', '追过的番剧', '导入的番剧', '个人添加的番剧'][s.source[0]];
        const tracks =
            extra < 0
                ? ['收录全部歌曲', '只收录 OP', '只收录 ED'][s.tracks]
                : extra === 3
                  ? '只收录插曲'
                  : '每部取' + extras[extra].label;
        const threshold = s.method === 1 && s.minVotes ? '至少 ' + s.minVotes + ' 人评分的' : '';
        const pick =
            s.method === 2
                ? ''
                : ['', '每年', '每季度'][scope] +
                  '选' +
                  (s.method === 0 ? '热度' : '评分') +
                  '最高的 ' +
                  s.n +
                  ' 部，';
        const pool =
            time || s.source[0] !== 0 || threshold
                ? time + (time && threshold ? '、' : '') + threshold + source
                : '全部番剧';
        $('sentence').textContent = pick
            ? '从 ' + pool + '中，' + pick + tracks + '。'
            : pool + '，' + tracks + '。';
        $('warnings').textContent = [
            result.missing ? result.missing + ' 部缺少排名数据' : '',
            pk ? '仅限公共曲目，至少 10 首' : '',
        ]
            .filter(Boolean)
            .join(' · ');
        $('notice').hidden = !pk && s.method === 2 && period === 0 && s.source[0] === 0 && !s.tracks && !s.seq;
        page = 0;
        view = 'all';
        refresh();
    }
    function el(tag, cls, str) {
        const n = document.createElement(tag);
        n.className = cls;
        n.textContent = str;
        return n;
    }

    let added = new Set(saved?.added),
        excluded = new Set(saved?.excluded),
        historyStack = [],
        base = [],
        staged = new Set(),
        view = 'all',
        limitShown = 36;
    const tracksFor = (a) => rankedTracks(a, state, true);
    const byId = new Map(data.map((a) => [a.id, a]));
    const tabs = { all: $('allRows'), added: $('addedRows'), excluded: $('excludedRows') };
    for (const [key, b] of Object.entries(tabs)) {
        b.onclick = () => {
            view = key;
            page = 0;
            refresh();
        };
    }
    function remember() {
        historyStack.push({ added: new Set(added), excluded: new Set(excluded), page, view });
        if (historyStack.length > 50) historyStack.shift();
    }
    function removeOne(a) {
        remember();
        added.delete(a.id);
        excluded.add(a.id);
        refresh();
    }
    $('undo').onclick = () => {
        const last = historyStack.pop();
        if (!last) return;
        added = last.added;
        excluded = last.excluded;
        page = last.page;
        view = last.view;
        refresh();
    };
    $('clear').onclick = () => {
        remember();
        added.clear();
        excluded.clear();
        refresh();
    };
    function refresh() {
        const selection = refineCatalog(data, base, { ...state, added, excluded });
        rows = selection.rows;
        songs = selection.songs;
        $('count').textContent = rows.length;
        $('total').textContent = songs.length;
        $('apply').disabled = songs.length < (pk ? 10 : 1);
        $('list').disabled = !rows.length;
        const changed = added.size + excluded.size > 0;
        $('undo').hidden = !historyStack.length;
        $('clear').hidden = !changed;
        $('views').hidden = !changed;
        if (!changed || (view === 'added' && !added.size) || (view === 'excluded' && !excluded.size)) {
            view = 'all';
        }
        tabs.added.textContent = '手动添加 ' + added.size;
        tabs.excluded.textContent = '已移除 ' + excluded.size;
        tabs.added.disabled = !added.size;
        tabs.excluded.disabled = !excluded.size;
        for (const [key, b] of Object.entries(tabs)) b.setAttribute('aria-pressed', String(view === key));
        showPage();
    }
    function pageSize() {
        return innerWidth <= 535 ? 5 : innerWidth <= 835 ? 7 : innerWidth <= 1060 ? 6 : 7;
    }
    let perPage = pageSize();
    function resize() {
        const n = pageSize();
        if (n === perPage) return;
        page = Math.floor((page * perPage) / n);
        perPage = n;
        showPage();
    }
    window.addEventListener('resize', resize);
    editor.onclose = () => {
        window.removeEventListener('resize', resize);
        host.remove();
    };
    function showPage() {
        const visible =
            view === 'all'
                ? rows
                : [...(view === 'added' ? added : excluded)]
                      .reverse()
                      .map((id) => byId.get(id))
                      .filter(Boolean)
                      .map((a) => ({ ...a, t: tracksFor(a) }));
        const pages = Math.ceil(visible.length / perPage);
        page = Math.min(Math.max(0, pages - 1), page);
        $('pages').textContent = (pages ? page + 1 : 0) + ' / ' + pages;
        $('prev').disabled = page <= 0;
        $('next').disabled = page + 1 >= pages;
        $('empty').hidden = !!visible.length;
        $('empty').textContent =
            view !== 'all' ? '这些作品已不在当前曲库中。' : '没有入选番剧，点「＋」手动添加，或放宽上方条件。';
        $('grid').replaceChildren();
        const plus = el('button', 'add', '');
        plus.id = 'add';
        plus.innerHTML =
            '<span><svg viewBox="0 0 40 40" aria-hidden="true"><path d="M20 5V35M5 20H35"/></svg>添加番剧</span><small>从全部曲库选</small>';
        if (personal) plus.querySelector('small').textContent = '本地或在线搜索';
        plus.onclick = openPicker;
        if (view !== 'excluded') $('grid').append(plus);
        for (const a of visible.slice(page * perPage, (page + 1) * perPage)) {
            const slot = el('div', 'slot', ''),
                card = el('button', 'card', ''),
                cover = el('span', 'cover', '');
            cover.append(el('em', '', '♪'));
            if (a.c) {
                const img = new Image();
                img.alt = '';
                img.onerror = () => img.remove();
                img.onload = () => cover.querySelector('em')?.remove();
                img.src = a.c;
                cover.append(img);
            }
            const info = el('span', 'posterInfo', '');
            info.append(
                el('small', '', a.k.replace('-', '.')),
                el('small', '', a.t.length ? a.t.length + ' 首' : '无匹配歌曲'),
            );
            card.append(cover, el('span', 'name', a.n), info);
            card.title = a.n;
            card.onclick = () => details(a.n, [a]);
            const remove = el('button', 'remove', '');
            const restore = view === 'excluded';
            remove.classList.toggle('restore', restore);
            remove.title = (restore ? '恢复《' : '从本次曲库移除《') + a.n + '》';
            remove.setAttribute('aria-label', remove.title);
            remove.onclick = () => {
                if (!restore) return removeOne(a);
                remember();
                excluded.delete(a.id);
                if (!base.some((item) => item.id === a.id)) added.add(a.id);
                refresh();
            };
            slot.append(card, remove);
            if (added.has(a.id)) slot.append(el('span', 'manual', '手动'));
            $('grid').append(slot);
        }
    }
    function openPicker() {
        staged.clear();
        $('query').value = '';
        $('picker').showModal();
        $('query').focus();
        search();
    }
    function localHelp() {
        $('help').textContent =
            '可跨年份和榜单补选，沿用当前歌曲范围（' +
            (more.value ? more.selectedOptions[0].textContent : choices.tracks[state.tracks]) +
            '）。';
    }
    function selectionCount() {
        $('confirm').disabled = !staged.size;
        $('confirm').textContent = staged.size ? '共添加 ' + staged.size + ' 部' : '添加';
    }
    function search(more = false) {
        tools?.cancel();
        localHelp();
        if (personal) $('online').disabled = !$('query').value.trim();
        if (!more) {
            limitShown = 36;
            $('available').scrollTop = 0;
        }
        const selected = new Set(rows.map((a) => a.id));
        const term = $('query').value.normalize('NFKC').trim().toLowerCase();
        const subject = subjectId(term);
        const results = data
            .filter((a) =>
                subject
                    ? a.subject === subject || a.songs.some((s) => s.bangumiId === subject)
                    : a.text.includes(term),
            )
            .sort(
                (a, b) =>
                    Number(selected.has(a.id)) - Number(selected.has(b.id)) ||
                    Number(excluded.has(b.id)) - Number(excluded.has(a.id)) ||
                    (b.heat || 0) - (a.heat || 0) ||
                    b.k.localeCompare(a.k),
            );
        $('matches').textContent = '当前搜索 · ' + results.length + ' 部';
        const list = $('available');
        list.replaceChildren();
        if (!results.length) {
            if (personal) {
                const pending = personal
                    .all()
                    .find(
                        (t) =>
                            !personal.hasFile(t) &&
                            (subject
                                ? t.bangumiId === subject
                                : [t.animeCN, t.animeNative, t.title]
                                      .join(' ')
                                      .normalize('NFKC')
                                      .toLowerCase()
                                      .includes(term)),
                    );
                if (pending) {
                    const btn = el('button', 'more', pending.animeCN + ' · 已保存，补充本机音频');
                    btn.onclick = () => tools.editSaved(pending);
                    list.append(btn);
                } else list.append(el('p', 'muted', '本地没有找到。可搜索 Bangumi，或手动补充。'));
            } else list.append(el('p', 'muted', '公共曲库没有匹配的番剧，换个关键词试试。'));
        }
        for (const a of results.slice(0, limitShown)) {
            const b = el('button', 'pick', ''),
                t = tracksFor(a);
            const img = new Image();
            img.alt = '';
            img.loading = 'lazy';
            if (a.c) img.src = a.c;
            const txt = el('span', '', a.n),
                mark = el('b', '', '');
            txt.append(el('small', '', a.k + ' · ' + t.length + ' 首' + (excluded.has(a.id) ? ' · 已移除' : '')));
            b.append(img, txt, mark);
            b.disabled = selected.has(a.id) || !t.length;
            function label() {
                b.setAttribute('aria-pressed', String(staged.has(a.id)));
                mark.textContent = selected.has(a.id)
                    ? '已入选'
                    : !t.length
                      ? '无匹配歌曲'
                      : staged.has(a.id)
                        ? '✓ 已选'
                        : '＋';
            }
            label();
            b.onclick = () => {
                if (staged.has(a.id)) staged.delete(a.id);
                else staged.add(a.id);
                label();
                selectionCount();
            };
            list.append(b);
        }
        if (results.length > limitShown) {
            const next = el('button', 'more', '查看更多');
            next.onclick = () => {
                limitShown += 36;
                search(true);
            };
            list.append(next);
        }
        selectionCount();
    }
    const tools =
        personal &&
        setupPersonal({
            root,
            $,
            el,
            personal,
            data,
            search,
            selectExisting(a) {
                $('query').value = a.n;
                search();
                if (tracksFor(a).length && !rows.some((r) => r.id === a.id)) {
                    staged.add(a.id);
                    search();
                    $('help').textContent = '本地已有，已选中「' + a.n + '」。';
                } else $('help').textContent = '本地已有「' + a.n + '」。';
            },
            onChange(id, ready, total, name) {
                data.splice(0, data.length, ...reloadCatalog());
                indexCatalog();
                updateYears();
                times[0] = { start: years.at(-1), end: years[0], months: [0] };
                if (period === 0) Object.assign(state, times[0]);
                byId.clear();
                for (const a of data) byId.set(a.id, a);
                staged.delete(id);
                if (!ready) {
                    added.delete(id);
                    excluded.delete(id);
                }
                update();
                $('query').value = name || '';
                const included = byId.has(id) ? tracksFor(byId.get(id)).length : 0;
                if (included) {
                    staged.add(id);
                    confirmSelection();
                    $('notice').hidden = false;
                    $('warnings').textContent =
                        '已保存到个人曲库 · ' + included + ' 首已入选' + (total > ready ? '，其余待补音频' : '');
                } else {
                    search();
                    $('help').textContent = !total
                        ? '已删除个人番剧。'
                        : !ready
                          ? '已保存资料。到「个人曲库」补充音频后即可出题。'
                          : '已保存，当前歌曲类型不匹配，请调整筛选。';
                }
            },
        });
    $('query').oninput = () => search();
    $('query').onkeydown = (e) => {
        if (
            tools &&
            e.key === 'Enter' &&
            !e.isComposing &&
            $('query').value.trim() &&
            !$('available').querySelector('.pick')
        )
            tools.online();
    };
    $('cancel').onclick = () => $('picker').close();
    $('confirm').onclick = confirmSelection;
    function confirmSelection() {
        if (!staged.size) return;
        remember();
        for (const id of staged) {
            excluded.delete(id);
            added.add(id);
        }
        $('picker').close();
        page = 0;
        refresh();
    }

    function details(title, items) {
        $('title').textContent = title;
        $('details').replaceChildren();
        for (const a of items) {
            const p = el('p', '', '');
            p.append(el('strong', '', a.n + (a.k ? ' · ' + a.k : '')));
            if (a.subject) {
                const link = el(
                    'a',
                    '',
                    'Bangumi · ' +
                        a.heat.toLocaleString('zh-CN') +
                        ' 收藏 · ' +
                        (a.votes ? a.score.toFixed(1) + ' 分（' + a.votes + ' 人）' : '暂无评分') +
                        ' ↗',
                );
                link.href = 'https://bgm.tv/subject/' + a.subject;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                p.append(el('span', '', ''), link);
            }
            for (const t of a.t)
                p.append(el('span', '', t.type + '　' + (t.titleCN || t.title) + ' · ' + t.artist));
            $('details').append(p);
        }
        $('modal').showModal();
        $('details').scrollTop = 0;
    }
    $('list').onclick = () => details('入选曲目 · 去重后 ' + $('total').textContent + ' 首可出题', rows);
    if (pk) $('apply').textContent = '应用到房间';
    $('apply').onclick = async () => {
        $('apply').disabled = true;
        try {
            if (await apply({ ...state, added: [...added], excluded: [...excluded] }, songs)) editor.close();
        } finally {
            $('apply').disabled = false;
        }
    };
    $('modal').querySelector('button').onclick = () => $('modal').close();
    $('modal').onclick = (e) => {
        if (e.target === $('modal')) $('modal').close();
    };
    $('prev').onclick = () => {
        page--;
        showPage();
    };
    $('next').onclick = () => {
        page++;
        showPage();
    };
    $('start').onchange = (e) => {
        state.start = e.target.value;
        if (state.start > state.end) state.end = state.start;
        update();
    };
    $('end').onchange = (e) => {
        state.end = e.target.value;
        if (state.end < state.start) state.start = state.end;
        update();
    };
    $('limit').oninput = (e) => {
        if (!e.target.value) return;
        state.n = Math.min(5000, Math.max(1, Math.floor(+e.target.value)));
        update();
    };
    $('limit').onblur = () => {
        $('limit').value = state.n;
    };
    $('reset').onclick = () => {
        state = initial();
        period = 0;
        customPeriod = undefined;
        update();
    };
    update();
}
