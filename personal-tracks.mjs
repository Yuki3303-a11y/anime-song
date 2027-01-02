export const PERSONAL_KEY = 'personal_tracks_v1';
export const newId = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
const validId = (value) => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
export function validPersonalTrack(song) {
    return (
        song?.origin === 'personal' &&
        validId(song.personalId) &&
        validId(song.recordingId) &&
        (song.fileId === undefined || validId(song.fileId)) &&
        ['anime', 'animeCN', 'animeNative', 'title', 'artist', 'season', 'coverImage'].every(
            (k) => typeof song[k] === 'string' && song[k].length <= 2000,
        ) &&
        !!song.anime.trim() &&
        !!song.animeCN.trim() &&
        !!song.title.trim() &&
        ['OP', 'ED', 'IN'].includes(song.type) &&
        (!song.coverImage || /^https:\/\//i.test(song.coverImage)) &&
        (!song.season || /^\d{4}-(01|04|07|10)$/.test(song.season)) &&
        ['bangumiId', 'anilistId', 'themeSequence', 'releaseYear'].every(
            (k) => song[k] === undefined || (Number.isSafeInteger(song[k]) && song[k] > 0),
        )
    );
}

let connection;
async function files(mode, task) {
    if (!connection)
        connection = new Promise((resolve, reject) => {
            const req = indexedDB.open('anime-song-personal-audio', 1);
            req.onupgradeneeded = () => req.result.createObjectStore('files');
            req.onerror = () => reject(req.error);
            req.onsuccess = () => resolve(req.result);
        });
    const db = await connection;
    return new Promise((resolve, reject) => {
        const tx = db.transaction('files', mode);
        const request = task(tx.objectStore('files'));
        tx.oncomplete = () => resolve(request?.result);
        tx.onabort = () => reject(tx.error);
    });
}

export async function checkFile(file) {
    if (!file.size || file.size > 64 * 1024 * 1024) throw new Error('请选择非空且不超过 64 MB 的音频。');
    const audio = new Audio();
    const url = URL.createObjectURL(file);
    try {
        await new Promise((resolve, reject) => {
            const fail = () => reject(new Error('无法播放「' + file.name + '」，请换一个音频文件。'));
            const timer = setTimeout(fail, 8000);
            audio.oncanplay = () => {
                clearTimeout(timer);
                resolve();
            };
            audio.onerror = () => {
                clearTimeout(timer);
                fail();
            };
            audio.preload = 'auto';
            audio.src = url;
        });
    } finally {
        audio.removeAttribute('src');
        URL.revokeObjectURL(url);
    }
}

export function createPersonalTracks(storage) {
    let snapshot = storage.getItem(PERSONAL_KEY),
        tracks = [];
    try {
        tracks = JSON.parse(snapshot || '[]').filter(validPersonalTrack);
    } catch {
        /* Do not overwrite malformed data below. */
    }
    const urls = new Map(),
        keys = new Set();
    const ready = tracks.some((t) => t.fileId)
        ? files('readonly', (s) => s.getAllKeys())
              .then((ids) => ids.forEach((id) => keys.add(id)))
              .catch(() => {})
        : Promise.resolve();
    const hasFile = (t) => keys.has(t.fileId);
    async function remove(ids) {
        for (const id of ids) {
            keys.delete(id);
            if (urls.has(id)) URL.revokeObjectURL(urls.get(id));
            urls.delete(id);
        }
        if (ids.length) await files('readwrite', (s) => ids.forEach((id) => s.delete(id))).catch(() => {});
    }
    return {
        ready,
        hasFile,
        all: () => tracks.slice(),
        playable: () => tracks.filter(hasFile),
        async audio(track) {
            await ready;
            const id = track.fileId;
            if (!keys.has(id)) return null;
            try {
                if (!urls.has(id)) {
                    const blob = await files('readonly', (s) => s.get(id));
                    if (!blob || !keys.has(id)) return null;
                    if (!urls.has(id)) urls.set(id, URL.createObjectURL(blob));
                }
                return { source: 'local', url: urls.get(id) };
            } catch {
                return null;
            }
        },
        async replace(personalId, entries) {
            await ready;
            const uploads = new Map();
            const updated = entries.map(({ song, file }) => {
                if (!file) return song;
                const fileId = newId();
                uploads.set(fileId, file);
                return { ...song, fileId };
            });
            const next = tracks.filter((t) => t.personalId !== personalId).concat(updated);
            if (next.length > 3000 || updated.some((t) => !validPersonalTrack(t) || t.personalId !== personalId))
                throw new Error('资料不完整或超过个人曲库上限。');
            if (snapshot && JSON.parse(snapshot).length !== tracks.length)
                throw new Error('已有数据格式异常，请先备份。');
            for (const file of uploads.values()) await checkFile(file);
            if (uploads.size) {
                try {
                    await files('readwrite', (s) => uploads.forEach((blob, id) => s.add(blob, id)));
                } catch {
                    throw new Error('无法保存音频，请检查浏览器存储空间，或先只保存资料。');
                }
            }
            try {
                if (storage.getItem(PERSONAL_KEY) !== snapshot)
                    throw new Error('其他页面修改了个人曲库，请刷新后重试。');
                const data = JSON.stringify(next);
                storage.setItem(PERSONAL_KEY, data);
                snapshot = data;
            } catch (error) {
                await remove([...uploads.keys()]);
                throw error;
            }
            const retained = new Set(next.map((t) => t.fileId));
            const old = tracks.filter((t) => t.personalId === personalId && t.fileId && !retained.has(t.fileId));
            tracks = next;
            uploads.forEach((_, id) => keys.add(id));
            await remove(old.map((t) => t.fileId));
            return updated;
        },
    };
}
