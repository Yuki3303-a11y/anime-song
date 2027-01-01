import { fetchBangumiIndex, parseIndexId } from './bangumi-index.mjs?v=1';
import { matchPKIndex, PK_COUNT } from './pk-library.mjs?v=2';

// Each host room owns one draft. Do not modify the solo filters or save
// directory membership to the room. Only the final ten keys are shared.
export function setupPKMixer({ library, years, songs, watched, imported, isActive, apply, onEdit }) {
    const el = id => document.getElementById(id);
    const selected = new Map();
    const sources = new Map(['preset:beginner', 'preset:regular', 'preset:expert', 'all', 'legacy']
        .map(id => [id, library.pools.get(id)]));
    sources.set('watched', { label: '我的追番', songs: watched });
    sources.set('imports', { label: '已导入', songs: library.current(imported).songs });
    const panel = el('pkMix');
    const input = el('pkIndexInput');
    const status = el('pkIndexStatus');
    const types = [...el('pkMixTypes').querySelectorAll('input')];
    let loading = false;
    let draft;

    function edit(open) {
        panel.classList.toggle('hidden', !open);
        el('pkQuick').classList.toggle('hidden', open);
        el('pkQuickTab').setAttribute('aria-pressed', String(!open));
        el('pkMixTab').setAttribute('aria-pressed', String(open));
        onEdit(open);
    }
    function refresh() {
        const allowed = new Set(types.filter(box => box.checked).map(box => box.value));
        const tracks = [...selected.values()].flatMap(pool => pool.songs).filter(song => allowed.has(song.type));
        draft = library.current(tracks);
        const count = draft.songs.length;
        el('pkMixCount').textContent = !allowed.size ? '请至少选择一种类型' :
            !selected.size ? '请选择曲库、季度或目录' :
            count + ' 首' + (count < PK_COUNT ? ' · 还差 ' + (PK_COUNT - count) + ' 首' : ' · 随机抽 10 题');
        el('pkMixApply').disabled = loading || count < PK_COUNT || !!input.value.trim();
        el('pkMixClear').disabled = loading;
        el('pkIndexAdd').disabled = loading;
        input.disabled = loading;
        panel.querySelectorAll('[data-mix-pk]').forEach(box => { box.checked = selected.has(box.dataset.mixPk); });
        const seasonKeys = [...el('pkMixMonths').querySelectorAll('[data-mix-pk]')];
        const yearBox = el('pkMixMonths').querySelector('[data-year-all]');
        yearBox.checked = seasonKeys.every(box => box.checked);
        yearBox.indeterminate = !yearBox.checked && seasonKeys.some(box => box.checked);
        const chips = [];
        for (const [id, pool] of selected) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.textContent = pool.label + ' ×';
            chip.setAttribute('aria-label', '移除' + pool.label);
            chip.onclick = () => { selected.delete(id); refresh(); };
            chips.push(chip);
        }
        el('pkMixSelected').replaceChildren(...chips);
    }
    function months() {
        const year = el('pkMixYear').value;
        const quarters = ['01', '04', '07', '10'].map(m => 'season:' + year + '-' + m).filter(id => library.pools.has(id));
        el('pkMixMonths').innerHTML = '<label><input type="checkbox" data-year-all> 全年</label>' +
            quarters.map(id => `<label><input type="checkbox" data-mix-pk="${id}"> ${Number(id.slice(-2))} 月</label>`).join('');
        refresh();
    }
    el('pkMixSources').innerHTML = [...sources].map(([id, pool]) =>
        `<label><input type="checkbox" data-mix-pk="${id}" ${pool.songs.length ? '' : 'disabled'}> ${pool.label} · ${pool.songs.length}</label>`).join('');
    el('pkMixYear').innerHTML = years.map(year => `<option value="${year}">${year} 年</option>`).join('');
    panel.onchange = event => {
        const box = event.target;
        if (box.id === 'pkMixYear') { months(); return; }
        const entries = box.hasAttribute('data-year-all') ? el('pkMixMonths').querySelectorAll('[data-mix-pk]') : [box];
        for (const entry of entries) {
            const id = entry.dataset.mixPk;
            if (!id) continue;
            if (box.checked) selected.set(id, sources.get(id) || library.pools.get(id));
            else selected.delete(id);
        }
        refresh();
    };
    el('pkQuickTab').onclick = () => edit(false);
    el('pkMixTab').onclick = () => edit(true);
    el('pkIndexTab').onclick = () => { edit(true); input.focus(); };
    input.oninput = () => {
        status.textContent = input.value.trim() ? '点击「加入组合」读取目录，再应用到房间。' : '';
        refresh();
    };
    el('pkIndexForm').onsubmit = async event => {
        event.preventDefault();
        if (loading) return;
        const raw = input.value.trim();
        const id = parseIndexId(raw) || parseIndexId('https://' + raw);
        if (!id) { status.textContent = '请输入目录号或目录链接，例如 bgm.tv/index/75323。'; return; }
        if (selected.has('index:' + id)) {
            input.value = '';
            status.textContent = '这个目录已在组合中。';
            refresh();
            return;
        }
        loading = true;
        status.textContent = '正在读取目录…';
        refresh();
        try {
            const subjects = await fetchBangumiIndex(id);
            if (!isActive()) return;
            const result = matchPKIndex(subjects, songs);
            if (result.songs.length) {
                selected.set('index:' + id, { label: '目录 ' + id, songs: result.songs });
                input.value = '';
            }
            status.textContent = `匹配 ${result.matched} 部 · ${result.songs.length} 首 OP / ED · ${result.missing} 部未收录` +
                (result.songs.length ? '' : '。请更换目录或清空输入。');
        } catch (error) {
            if (isActive()) status.textContent = error.name === 'TimeoutError' || error instanceof TypeError
                ? '目录读取超时或网络不可用，请重试。' : error.message;
        } finally {
            if (isActive()) { loading = false; refresh(); }
        }
    };
    el('pkMixApply').onclick = async () => {
        if (!loading && !el('pkMixApply').disabled && await apply(draft) && isActive()) edit(false);
    };
    el('pkMixClear').onclick = () => {
        selected.clear();
        input.value = '';
        status.textContent = '';
        types.forEach(box => { box.checked = true; });
        refresh();
    };
    input.value = '';
    status.textContent = '';
    types.forEach(box => { box.checked = true; });
    months();
    edit(false);
}
