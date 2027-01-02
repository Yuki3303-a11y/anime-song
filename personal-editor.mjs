import { findThemes, fold, searchBangumi, subjectId } from './personal-metadata.mjs?v=1';
import { newId } from './personal-tracks.mjs?v=1';
import { animeKey } from './library-tools.mjs?v=7';

const form = `<dialog id="personalEdit" aria-labelledby="personalTitle">
    <div class="between"><h3 id="personalTitle"></h3><button class="close" id="leaveEdit" aria-label="取消编辑">✕</button></div>
    <div id="profile">
        <img id="poster" alt="">
        <div>
            <label>番剧名称<input id="showName" maxlength="200" placeholder="输入番名" autocomplete="off"></label>
            <div class="items"><input id="year" type="number" min="1900" max="2200" placeholder="年份" aria-label="播出年份">
            <select id="quarter" aria-label="播出季度"><option value="01">1 月番</option><option value="04">4 月番</option><option value="07">7 月番</option><option value="10">10 月番</option></select></div>
            <small id="native"></small>
        </div>
    </div>
    <div class="between"><strong>收录曲目</strong><button id="another">＋ 补一首</button></div>
    <p class="muted" id="credits" role="status"></p>
    <div id="tracksEdit"></div>
    <p class="muted">可先存资料。选择你有权使用的本机音频后，这首歌才能在单人模式试听和出题。音频不上传，清除站点数据会丢失。</p>
    <div id="validation" role="alert"></div>
    <div class="between"><button id="deleteShow">删除番剧</button><button class="primary" id="storeShow">保存到个人曲库</button></div>
</dialog>`;

export function setupPersonal({ root, $, el, personal, data, selectExisting, onChange, search }) {
    const panel = document.createElement('div');
    panel.innerHTML = form;
    root.append(panel);
    const dialog = $('personalEdit'),
        query = $('query'),
        list = $('available');
    let controller,
        editing,
        saving = false;
    const cancel = () => controller?.abort();
    const start = () => {
        cancel();
        controller = new AbortController();
        return controller.signal;
    };
    const groups = () => {
        const map = new Map();
        for (const song of personal.all()) {
            if (!map.has(song.personalId)) map.set(song.personalId, []);
            map.get(song.personalId).push(song);
        }
        return [...map.values()];
    };
    function result(show, info, label, action) {
        const b = el('button', 'pick', ''),
            title = el('span', '', show.animeCN),
            img = new Image();
        img.alt = '';
        img.loading = 'lazy';
        if (show.coverImage) img.src = show.coverImage;
        title.append(el('small', '', info));
        b.append(img, title, el('b', '', label));
        b.onclick = action;
        list.append(b);
    }
    function status(msg) {
        list.replaceChildren(el('p', 'muted', msg));
        $('matches').textContent = '';
    }
    function manage() {
        cancel();
        query.value = '';
        $('online').disabled = true;
        list.replaceChildren();
        $('help').textContent = '个人曲库 · 选择番剧可编辑资料、补充音频或删除。';
        const saved = groups().reverse();
        if (!saved.length) status('还没有个人番剧。可以搜索 Bangumi 或手动补充。');
        for (const tracks of saved) {
            const ready = tracks.filter(personal.hasFile).length;
            result(
                tracks[0],
                ready + ' / ' + tracks.length + ' 首可出题',
                ready < tracks.length ? '补音频' : '编辑',
                () => edit(tracks[0], tracks),
            );
        }
        $('matches').textContent = '个人曲库 · ' + saved.length + ' 部';
    }
    const existing = (show) =>
        data.find(
            (a) =>
                (show.anilistId && a.songs[0].anilistId === show.anilistId) ||
                (show.bangumiId &&
                    (a.subject === show.bangumiId || a.songs.some((s) => s.bangumiId === show.bangumiId))),
        );
    async function online() {
        const term = query.value.trim();
        if (!term) {
            query.focus();
            return;
        }
        const signal = start();
        $('help').textContent = 'Bangumi · 请核对版本和首播年份，选中后查询主题曲。';
        status('正在搜索…');
        try {
            const results = await searchBangumi(term, signal);
            if (signal.aborted) return;
            if (!results.length) {
                status('Bangumi 没有找到，换个名称或手动补充。');
                return;
            }
            list.replaceChildren();
            $('matches').textContent = 'Bangumi · ' + results.length + ' 部';
            for (const show of results) {
                const saved = groups().find((g) => g[0].bangumiId === show.bangumiId);
                const match = existing(show);
                result(
                    show,
                    [show.platform, show.date, show.animeNative !== show.animeCN ? show.animeNative : '']
                        .filter(Boolean)
                        .join(' · '),
                    saved ? '编辑' : match ? '本地已有' : '查主题曲',
                    () => {
                        if (saved) edit(saved[0], saved);
                        else if (match) selectExisting(match);
                        else edit(show);
                    },
                );
            }
        } catch {
            if (!signal.aborted) status('暂时无法查询 Bangumi。请重试，或手动补充。');
        }
    }
    function addRow(track = {}) {
        const row = el('div', 'songEntry', '');
        row.innerHTML = `<div class="songFields"><input type="checkbox" checked aria-label="收录这首歌">
            <select aria-label="歌曲类型"><option>OP</option><option>ED</option><option>IN</option></select>
            <input class="songName" maxlength="300" placeholder="歌名" aria-label="歌名">
            <input class="singer" maxlength="300" placeholder="歌手（可补填）" aria-label="歌手"></div>
            <div class="mediaPick"><label><input type="file" accept="audio/*"><span></span></label><small></small></div>`;
        const file = row.querySelector('[type=file]');
        const check = row.querySelector('[type=checkbox]');
        row.track = track;
        row.querySelector('select').value = track.type || 'OP';
        row.querySelector('.songName').value = track.title || '';
        row.querySelector('.singer').value = track.artist || '';
        check.onchange = () => {
            row.classList.toggle('omit', !check.checked);
            for (const input of row.querySelectorAll('input:not([type=checkbox]),select'))
                input.disabled = !check.checked;
        };
        row.querySelector('.mediaPick span').textContent = personal.hasFile(track) ? '更换音频' : '选择音频';
        const status = row.querySelector('small');
        const hint = personal.hasFile(track) ? '本机已有音频' : '待补音频';
        status.textContent = hint;
        file.onchange = () => {
            status.textContent = file.files[0]?.name || hint;
        };
        $('tracksEdit').append(row);
        return row;
    }
    async function edit(show, tracks) {
        const signal = start();
        editing = { ...show, origin: 'personal', personalId: show.personalId || newId() };
        $('personalTitle').textContent = tracks ? '编辑个人番剧' : show.bangumiId ? '确认番剧与主题曲' : '手动补充';
        $('deleteShow').hidden = !tracks;
        $('poster').hidden = !show.coverImage;
        if (show.coverImage) $('poster').src = show.coverImage;
        else $('poster').removeAttribute('src');
        $('showName').value = show.animeCN;
        $('native').textContent = show.animeNative || '';
        const date = show.date || show.season || '';
        $('year').value = date.slice(0, 4);
        $('quarter').value = String(1 + 3 * Math.floor((Number(date.slice(5, 7) || 1) - 1) / 3)).padStart(2, '0');
        $('validation').textContent = '';
        $('tracksEdit').replaceChildren();
        $('credits').textContent = tracks ? '取消勾选会在保存时移除该曲目。' : '';
        $('storeShow').disabled = false;
        $('another').disabled = false;
        dialog.showModal();
        dialog.scrollTop = 0;
        if (tracks) {
            tracks.forEach(addRow);
            return;
        }
        if (!show.bangumiId) {
            addRow();
            return;
        }
        $('credits').textContent = '正在核对原名、首播日期并查询主题曲…';
        $('storeShow').disabled = true;
        $('another').textContent = '改为手填';
        try {
            const res = await findThemes(show, signal);
            if (signal.aborted) return;
            editing.anilistId = res.anilistId;
            const match = existing(editing);
            if (match) {
                dialog.close();
                selectExisting(match);
                return;
            }
            if (!res.tracks.length) {
                $('credits').textContent = '没有可确认的主题曲，请手动填写。';
                addRow();
            } else {
                $('credits').textContent = 'AnimeThemes · 请核对曲目，取消勾选可跳过不想收录的歌曲。';
                res.tracks.forEach(addRow);
            }
        } catch {
            if (!signal.aborted) {
                $('credits').textContent = '主题曲查询失败，番剧资料已保留，可手动填写。';
                addRow();
            }
        } finally {
            if (!signal.aborted) stopLoading();
        }
    }
    function stopLoading() {
        $('storeShow').disabled = false;
        $('another').textContent = '＋ 补一首';
    }
    $('another').onclick = () => {
        if ($('storeShow').disabled) {
            cancel();
            stopLoading();
            $('credits').textContent = '';
        }
        addRow({ type: $('tracksEdit').children.length === 1 ? 'ED' : 'OP' })
            .querySelector('.songName')
            .focus();
    };
    function collect() {
        const name = $('showName').value.trim(),
            year = $('year').value;
        if (!name || (year && !/^\d{4}$/.test(year)) || !$('year').checkValidity())
            throw new Error('请填写番名，年份可留空或填写 1900 至 2200。');
        const same = (track) =>
            fold(track.animeCN || track.anime) === fold(name) &&
            (!year || !track.season || track.season.startsWith(year));
        if (
            personal.all().some((t) => t.personalId !== editing.personalId && same(t)) ||
            data.some(
                (a) =>
                    a.songs[0].origin !== 'personal' &&
                    same(a.songs[0]) &&
                    !(editing.bangumiId && a.subject && editing.bangumiId !== a.subject),
            )
        )
            throw new Error('这部番剧已在本地或个人曲库，请返回搜索。如为不同版本，可在番名中补充季数。');
        const entries = [],
            seen = new Set();
        for (const row of $('tracksEdit').children) {
            if (!row.querySelector('[type=checkbox]').checked) continue;
            const title = row.querySelector('.songName').value.trim(),
                artist = row.querySelector('.singer').value.trim();
            const type = row.querySelector('select').value;
            if (!title) throw new Error('请填好勾选的歌名，或取消勾选。');
            const key = [type, fold(title), fold(artist)].join('|');
            if (seen.has(key)) throw new Error('重复曲目「' + title + '」，请只勾选一次。');
            seen.add(key);
            const song = {
                origin: 'personal',
                personalId: editing.personalId,
                recordingId: row.track.recordingId || newId(),
                fileId: row.track.fileId,
                bangumiId: editing.bangumiId,
                anilistId: editing.anilistId,
                anime: name,
                animeCN: name,
                animeNative: editing.animeNative || '',
                coverImage: editing.coverImage || '',
                season: year ? year + '-' + $('quarter').value : '',
                releaseYear: year ? Number(year) : undefined,
                themeSequence: row.track.themeSequence || entries.filter((e) => e.song.type === type).length + 1,
                title,
                titleCN: title,
                artist,
                type,
            };
            entries.push({ song, file: row.querySelector('[type=file]').files[0] });
        }
        if (!entries.length) throw new Error('请至少勾选一首歌曲。');
        return entries;
    }
    async function save(deleting = false) {
        if (saving) return;
        const message = $('validation');
        try {
            const entries = deleting ? [] : collect();
            const removed = personal
                .all()
                .filter(
                    (t) =>
                        t.personalId === editing.personalId &&
                        !entries.some((e) => e.song.recordingId === t.recordingId),
                );
            if (
                removed.length &&
                !confirm('将从个人曲库移除 ' + removed.length + ' 首歌和对应的本机音频，确认继续？')
            )
                return;
            saving = true;
            panel.inert = true;
            message.textContent = '正在保存…';
            const updated = await personal.replace(editing.personalId, entries);
            dialog.close();
            onChange(
                animeKey(editing),
                updated.filter(personal.hasFile).length,
                updated.length,
                updated[0]?.animeCN,
            );
        } catch (error) {
            if (dialog.open) {
                message.textContent = error.message;
                message.scrollIntoView({ block: 'nearest' });
            } else {
                console.error('更新个人曲库视图失败', error);
                $('help').textContent = '资料已保存，请刷新后重新打开曲库。';
            }
        } finally {
            panel.inert = false;
            saving = false;
        }
    }
    $('storeShow').onclick = () => save();
    $('deleteShow').onclick = () => save(true);
    $('leaveEdit').onclick = () => dialog.close();
    dialog.oncancel = (e) => {
        if (saving) e.preventDefault();
    };
    dialog.onclose = () => {
        cancel();
        stopLoading();
    };
    $('picker').onclose = cancel;
    $('online').onclick = online;
    $('manual').onclick = () => edit({ animeCN: subjectId(query.value) ? '' : query.value.trim() });
    $('manage').onclick = manage;
    $('local').onclick = () => {
        cancel();
        search();
    };
    return {
        cancel,
        online,
        editSaved: (song) =>
            edit(
                song,
                groups().find((g) => g[0].personalId === song.personalId),
            ),
    };
}
