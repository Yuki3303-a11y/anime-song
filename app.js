import { animeAnswerKeyFor } from './quiz-answers.mjs?v=1';
import { parseIndexId, fetchBangumiIndex } from './bangumi-index.mjs?v=1';
import { SONGS, PK_SONGS } from './songs.js?v=96';
import { createRankCatalog, rankedSongs } from './library-ranking.mjs?v=3';
import { createPKLibrary, PK_COUNT, changeWaitingPool, buildPKChoices, canRematch, makeRematchDraw, restartPKRoom, encodePKReview, decodePKReview } from './pk-library.mjs?v=4';
import { setupPKMixer } from './pk-mixer.mjs?v=3';
import { SEASONAL_POOLS } from './seasonal-pools.js?v=48';
import { SEASONAL_COVERS } from './seasonal-covers.js?v=6';
import { LEGACY_COVERS } from './legacy-covers.js?v=1';
import { HISTORICAL_ANIME_RANKS } from './historical-ranks.js?v=1';
import { PRESET_SEASON_RANKS } from './preset-ranks.js?v=1';
import { LIBRARY_PRESETS, getPresetId, buildPresetPools } from './library-presets.mjs?v=1';
import { ANIME_QUESTION_CONTEXT, ANIME_PREMIERE_YEARS } from './anime-question-context.mjs?v=3';
import { buildQuarterCatalog, sourceSelection, sourceFromSelection, selectMixedSongs, createPreviewSession, searchLibraryTracks, groupLibrarySongs, sortAnimeByHeat } from './library-navigation.mjs?v=9';
import { animeKey, trackKey, filterWatchedSongs, putAudioCheck, putFeedback, createCatalogHistory, migrateLegacySongSelection } from './library-tools.mjs?v=7';
import { PREVIOUS_CATALOG_KEYS } from './catalog-key-history.mjs?v=2';
import { rankAudioCandidates, uniqueChallengePool, challengeTrackKey, audioSearchQueries, pickReplacementSong } from './audio-selection.mjs?v=10';
import { normalizeImportedSong, createPersonalBackup, parsePersonalBackup, restorePersonalBackup, describePersonalBackup } from './personal-backup.mjs?v=8';
import { createPersonalTracks } from './personal-tracks.mjs?v=1';
import { createAudioPrefetch, preparationBudget, preparedIndex, prioritizePrepared } from './audio-prefetch.mjs?v=3';
import { createQuizBuffer } from './quiz-buffer.mjs?v=2';

const QUARTER_CATALOG = buildQuarterCatalog(SONGS, SEASONAL_POOLS);
const publishedSeasons = Object.keys(QUARTER_CATALOG).sort().reverse();
const builtinSongs = Object.values(QUARTER_CATALOG).flat();
const PRESET_POOLS = buildPresetPools(QUARTER_CATALOG, HISTORICAL_ANIME_RANKS, PRESET_SEASON_RANKS);

// =====================================================================
// Firebase
// =====================================================================
const firebaseConfig = {
    apiKey: "AIzaSyB56AgyW8z294B9ni8afp72ZPZhfRJ0jNw",
    authDomain: "animequiz-a16c1.firebaseapp.com",
    projectId: "animequiz-a16c1",
    storageBucket: "animequiz-a16c1.firebasestorage.app",
    messagingSenderId: "687982181232",
    appId: "1:687982181232:web:50f2582291064a6a9dedb5",
    databaseURL: "https://animequiz-a16c1-default-rtdb.asia-southeast1.firebasedatabase.app"
};
let db, auth, user, roomId, roomUnsub;
let ref, get, onValue, update, runTransaction, serverTimestamp, signInAnonymously;
let firebaseConnection;

function connectFirebase() {
    if (firebaseConnection) return firebaseConnection;
    $('uidText').textContent = '联机连接中…';
    firebaseConnection = (async () => {
        if (!auth) {
            const [appSdk, authSdk, dbSdk] = await Promise.all([
                import('https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js'),
                import('https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js'),
                import('https://www.gstatic.com/firebasejs/11.6.1/firebase-database.js')
            ]);
            const app = appSdk.initializeApp(firebaseConfig);
            db = dbSdk.getDatabase(app);
            ({ ref, get, onValue, update, runTransaction, serverTimestamp } = dbSdk);
            signInAnonymously = authSdk.signInAnonymously;
            auth = authSdk.getAuth(app);
        }
        await auth.authStateReady();
        user = auth.currentUser || (await signInAnonymously(auth)).user;
        $('statusDot').classList.add('online');
        $('uidText').textContent = user.uid.slice(0, 6);
        return true;
    })().catch(error => {
        firebaseConnection = null;
        $('uidText').textContent = '联机暂不可用';
        console.warn('[PK] 无法连接联机服务', error);
        return false;
    });
    return firebaseConnection;
}

// =====================================================================
// Game State
// =====================================================================
const gameState = {
    mode: 'single',
    gameMode: 'anime',      // 单人子模式: anime / song / artist / mixed
    guessType: 'anime',     // 当前题题型: anime / song / artist
    hints: { h1: false, h2: false },  // 提示使用状态（h1/h2 各一次）
    playlist: [],
    activePool: [],
    questionIndex: 0,
    questionCount: 10,
    score: 0,
    opponentScore: 0,
    correctAnime: '',
    currentSong: null,
    isLocked: false,
    isPlaying: false,
    combo: 0,
    maxCombo: 0,
    correctCount: 0,
    answerHistory: [],
    viewingHistory: false,
    fetchGeneration: 0,
    lastAudioResult: null,
    mediaState: 'idle',
    mediaRetryCount: 0,
    recoveringAudio: false,
    failedAudioSources: new Set(),
    failedBiliVideos: new Set(),
    failedYtVideos: new Set(),
    failedItunesUrls: new Set(),
};

const $ = id => document.getElementById(id);
function escapeHTML(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
let audio = $('audioEl');
const quizBuffer = createQuizBuffer();
const progressFill = $('progressFill');

// =====================================================================
// Timeout Constants
// =====================================================================
const ITUNES_TIMEOUT = 5000;       // iTunes API fetch timeout (ms)
const YT_TIMEOUT = 6000;           // YouTube Data API search timeout (ms)
const ANILIST_TIMEOUT = 4000;      // AniList GraphQL timeout (ms)
const BANGUMI_TIMEOUT = 4000;      // Bangumi search timeout (ms)
const NOTIFY_DURATION = 2500;      // Toast auto-dismiss duration (ms)
const PK_RETRY_DELAY = 1000;       // PK retry backoff (ms)
const PK_RETRY_COUNT = 3;          // PK max retry attempts

const BILI_TIMEOUT = 12000;        // B站 proxy fetch timeout (ms)
const BILI_SEARCH_BUDGET = 10000;  // B站整体搜索预算（含4条查询，不再等到15s）
const BILI_QUERY_BUDGET = 7000;    // B站单条搜索查询预算，慢查询到点放弃，不阻塞
const YT_SEARCH_BUDGET = 7000;     // YouTube 整体搜索预算（并行查询）
const GATHER_GRACE = 1500;          // 首个音源就绪后，给其它音源的额外收集窗口
const GATHER_HARD = 8000;          // 音源候选收集硬上限
const STRONG_SCORE = 90;           // 可立即采用的高置信候选分数

// B站代理失败状态（用于提示分级：代理不可达 / 取流被风控 / 无搜索结果）
const biliProxyState = { down: false, notified: false, reason: null };
const BILI_WORKER_URL_DEFAULT = 'https://anime-song-gamma.vercel.app';
function normalizeLocalProxyUrl(value) {
    return value.replace(/^http:\/\/localhost(?=[:/]|$)/i, 'http://127.0.0.1');
}
window.BILI_WORKER_URL = (() => {
    try { return normalizeLocalProxyUrl(localStorage.getItem('bili_proxy_url_v1') || BILI_WORKER_URL_DEFAULT); }
    catch { return BILI_WORKER_URL_DEFAULT; }
})();

// 自动探测本地代理：用户没手动设置代理地址时，若本机代理（bili-proxy.mjs）在运行就自动使用它。
// 本地代理从用户自己网络访问 B站，不会被境外服务器风控，B站模式更稳。
function probeLocalProxy() {
    try {
        if (localStorage.getItem('bili_proxy_url_v1')) return; // 用户已手动指定代理，不覆盖
    } catch { return; }
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 1500);
    fetch('http://127.0.0.1:8765/api/search?q=__probe__', { signal: ctl.signal })
        .then(r => {
            clearTimeout(t);
            if (r.ok) {
                window.BILI_WORKER_URL = 'http://127.0.0.1:8765';
                console.log('[Bili] 已自动使用本地代理 http://127.0.0.1:8765');
            }
        })
        .catch(() => clearTimeout(t));
}

// =====================================================================
// Filter State
// =====================================================================
const filterState = { types: new Set(), source: null, watchedOnly: (() => {
    try { return localStorage.getItem('watched_only_v1') === '1'; }
    catch { return false; }
})() };
const SOURCE_MIX_KEY = 'song_source_mix_v1';
let hasRetiredSelectionMix = false;
let retiredSelectionSource = false;
function defaultSourceMix() {
    return { legacy: false, seasons: [...publishedSeasons], imported: true, watched: false };
}
function loadSourceMix() {
    try {
        const saved = JSON.parse(localStorage.getItem(SOURCE_MIX_KEY) || 'null');
        if (!saved || !Array.isArray(saved.seasons)) return defaultSourceMix();
        hasRetiredSelectionMix = Object.hasOwn(saved, 'selected');
        retiredSelectionSource = saved.selected === true;
        return { legacy: !!saved.legacy, seasons: saved.seasons.filter(key => QUARTER_CATALOG[key]?.length),
            imported: !!saved.imported, watched: !!saved.watched };
    } catch { return defaultSourceMix(); }
}
filterState.mix = loadSourceMix();
try { if (localStorage.getItem('song_source_mode_v1') === 'mix') filterState.source = 'mix'; } catch {}
try {
    const raw = localStorage.getItem('game_settings_v1');
    if (raw) {
        parsePersonalBackup(JSON.stringify({ format: 'anime-song-personal-backup', version: 1, data: { game_settings_v1: raw } }));
        const saved = JSON.parse(raw);
        gameState.questionCount = saved.questionCount;
        filterState.types = new Set(saved.types);
        filterState.ranked = saved.ranked;
        filterState.source = saved.source?.startsWith('season:') && !QUARTER_CATALOG[saved.source.slice(7)] ? null : saved.source;
        if (filterState.source === 'legacy') {
            filterState.mix = { legacy: true, seasons: [], imported: false, watched: false };
            retiredSelectionSource = false;
            filterState.source = 'mix';
            localStorage.setItem(SOURCE_MIX_KEY, JSON.stringify(filterState.mix));
        }
    }
} catch { /* Ignore invalid saved preferences; keep defaults. */ }
function saveGameSettings() {
    try { localStorage.setItem('game_settings_v1', JSON.stringify({ questionCount: gameState.questionCount,
        types: [...filterState.types], source: filterState.source, ranked: filterState.ranked })); } catch {}
}

const PERSONAL_KEYS = {
    watched: 'watched_anime_v1', audio: 'local_audio_checks_v1', feedback: 'song_feedback_v1'
};
function readPersonalList(key) {
    try {
        const parsed = JSON.parse(localStorage.getItem(key) || '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
}
function savePersonalList(key, entries) {
    try { localStorage.setItem(key, JSON.stringify(entries)); }
    catch (error) { console.warn('[Library] local save failed:', error); }
}
const catalogHistory = createCatalogHistory(SONGS, SEASONAL_POOLS, PREVIOUS_CATALOG_KEYS);
let watchedAnimeKeys = catalogHistory.watched(readPersonalList(PERSONAL_KEYS.watched).filter(key => typeof key === 'string'));
let audioChecks = readPersonalList(PERSONAL_KEYS.audio).map(catalogHistory.record);
const rejectedAudio = new Set(readPersonalList('rejected_audio_v1').filter(key => typeof key === 'string'));
let songFeedback = readPersonalList(PERSONAL_KEYS.feedback).map(catalogHistory.record);
// Retired per-song choices become follows once; imported songs are read before their cache is initialized.
try {
    const oldKey = 'selected_song_keys_v1';
    if (localStorage.getItem(oldKey) !== null || hasRetiredSelectionMix) {
        const migrated = migrateLegacySongSelection({
            songs: [...SONGS, ...Object.values(SEASONAL_POOLS).flat(),
                ...readPersonalList('custom_songs_v1').map(normalizeImportedSong).filter(Boolean)],
            history: catalogHistory, watchedKeys: watchedAnimeKeys,
            selectedKeys: readPersonalList(oldKey).filter(key => typeof key === 'string'),
            mix: { ...filterState.mix, selected: retiredSelectionSource }, defaultMix: defaultSourceMix()
        });
        watchedAnimeKeys = migrated.watchedKeys;
        filterState.mix = migrated.mix;
        if (migrated.resetWatchedOnly) filterState.watchedOnly = false;
        localStorage.setItem(PERSONAL_KEYS.watched, JSON.stringify(watchedAnimeKeys));
        localStorage.setItem(SOURCE_MIX_KEY, JSON.stringify(filterState.mix));
        if (migrated.resetWatchedOnly) localStorage.setItem('watched_only_v1', '0');
        localStorage.removeItem(oldKey);
    }
} catch (error) {
    console.warn('[Library] selection migration will retry on the next load:', error);
}
function getWatchedAnimeKeys() { return watchedAnimeKeys; }
function recordLocalAudioCheck(song, status, source = '', reason = '') {
    if (!song) return;
    audioChecks = putAudioCheck(audioChecks, song, status, source, Date.now(), reason);
    savePersonalList(PERSONAL_KEYS.audio, audioChecks);
}

let audioSourcePref = (() => {
    try {
        const saved = localStorage.getItem('audio_source_pref_v1');
        return saved === 'bilibili-only' || saved === 'itunes-youtube' ? saved : 'smart';
    } catch { return 'smart'; }
})();

function saveAudioSourcePref(value) {
    gameState.audioPrefetch?.cancel(true);
    gameState.youtubeUnavailableUntil = 0;
    try {
        if (value === null) localStorage.removeItem('audio_source_pref_v1');
        else localStorage.setItem('audio_source_pref_v1', value);
        audioSourcePref = value;
    } catch {}
}

function updateFilterCount() {
    saveGameSettings();
    const available = getFilteredSongs();
    const pool = uniqueChallengePool(available);
    const count = pool.length;
    const presetId = getPresetId(filterState.source);
    const preset = LIBRARY_PRESETS.find(item => item.id === presetId);
    $('filterCount').textContent = `${preset ? `${preset.label} · ` : ''}共 ${count} 首可选`;
    const selected = sourceSelection(filterState.source);
    const sourceName = filterState.source === 'ranked' ? ['热度筛选','评分筛选','自选曲库'][filterState.ranked.method] :
        preset?.label || (selected.group === 'mix' ? '自由组合' : selected.group === 'all' ? '全部歌曲' : selected.group === 'custom' ? '我的导入' :
        selected.official === 'season' ? `${selected.season.slice(0, 4)} 年 ${Number(selected.season.slice(5))} 月番剧` : '全部季度番剧');
    $('menuSourceSummary').textContent = `${sourceName}${filterState.watchedOnly ? ' · 仅追番' : ''} · ${new Set(pool.map(animeKey)).size} 部 / ${count} 首`;
    $('librarySourceStatus').textContent = $('menuSourceSummary').textContent;
    const homeRange = filterState.source !== 'ranked' && !filterState.types.size && !filterState.watchedOnly
        ? (selected.group === 'all' ? 'all' : presetId) : null;
    document.querySelectorAll('[data-action="applyPreset"]').forEach(button => {
        const active = button.dataset.value === homeRange;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
        button.disabled = button.dataset.value !== 'all' && !PRESET_POOLS[button.dataset.value]?.length;
    });
    $('homePresetSummary').textContent = homeRange ? '已应用' : '';
    updateHomeHero(pool);
    warmHomeDraw(available);
    if (typeof selectedLibraryTab !== 'undefined' && selectedLibraryTab === 'current' &&
        !$('v-library').classList.contains('hidden')) renderCurrentLibrary();
}

// =====================================================================
// In-Memory Cache Layer (reads localStorage once, fast access after)
// =====================================================================
class MemCache {
    constructor(key, maxEntries, ttlMs) {
        this._key = key;
        this._max = maxEntries;
        this._ttlMs = ttlMs;       // undefined = no expiry
        this._data = null;
        this._dirty = false;
        this._timer = 0;
    }
    _load() {
        if (this._data) return;
        try { this._data = JSON.parse(localStorage.getItem(this._key) || '{}'); }
        catch (e) { console.error('[Cache] _load:', e); this._data = {}; }
    }
    get(k) {
        this._load();
        const entry = this._data[k];
        if (!entry) return null;
        // With TTL, entries are { value, ts } wrappers; check expiry
        if (this._ttlMs && typeof entry === 'object' && 'ts' in entry) {
            if (Date.now() - entry.ts > this._ttlMs) {
                delete this._data[k];
                this._dirty = true;
                this._scheduleFlush();
                return null;
            }
            return entry.value;
        }
        return entry;
    }
    set(k, v) {
        this._load();
        const stored = this._ttlMs ? { value: v, ts: Date.now() } : v;
        this._data[k] = stored;
        this._dirty = true;
        const keys = Object.keys(this._data);
        if (keys.length > this._max) {
            keys.slice(0, keys.length - this._max).forEach(k => delete this._data[k]);
        }
        this._scheduleFlush();
    }
    _scheduleFlush() {
        if (this._timer) return;
        this._timer = setTimeout(() => {
            this._timer = 0;
            if (!this._dirty) return;
            try { localStorage.setItem(this._key, JSON.stringify(this._data)); }
            catch (e) { console.error('[Cache] _flush:', e); }
            this._dirty = false;
        }, 200);
    }
    delete(k) {
        this._load();
        if (k in this._data) {
            delete this._data[k];
            this._dirty = true;
            this._scheduleFlush();
        }
    }
    clear() {
        this._data = {};
        this._dirty = true;
        this._flush();
    }
    _flush() {
        if (this._timer) { clearTimeout(this._timer); this._timer = 0; }
        if (!this._dirty) return;
        try { localStorage.setItem(this._key, JSON.stringify(this._data)); }
        catch (e) { console.error('[Cache] _flush:', e); }
        this._dirty = false;
    }
}

const animeDetailCache = new MemCache('anime_detail_cache_v2', 300);
const youtubeCache = new MemCache('youtube_cache_v1', 200);
const bilibiliCache = new MemCache('bilibili_cache_v3', 200, 24 * 60 * 60 * 1000);
const bilibiliAudioCache = new MemCache('bilibili_audio_cache_v1', 200, 30 * 60 * 1000);

// =====================================================================
// YouTube Full Song Player
// =====================================================================
// YouTube Data API keys — add more to increase daily quota (100 searches/key/day)
const YT_API_KEYS = [
    'AIzaSyDD0nNleGHHrbuMahHvoPGJCJe4a8zKIV8',
    'AIzaSyDLd9r91wT0DZdQmTKlXxZCdYFtZBsaasY',
    'AIzaSyBXRRu63opUKrGQhu3E5yUI9gYUTedxLrQ',
    'AIzaSyBNFNUYb7cN9q6ROEslJwU16K5tqxXu9o0',
    'AIzaSyD3Thxm5vMGTja9h5hW91zHALjJ8vCXGyU',
];
let ytKeyIndex = 0;
const ytKeyExhausted = new Set(); // indices of keys known to be over quota
let ytPlayer = null;
let ytReady = false;
let youtubeApiPromise = null;
let fpProgressInterval = null;
let fpAudioInterval = null;
let fpUseAudio = false;  // true when full player falls back to native <audio>

// Quiz YouTube fallback state
const quizYT = { active: false, videoId: null, timer: null };
let quizProgressInterval = null;

function ensureYouTubeAPI() {
    if (Date.now() < (gameState.youtubeUnavailableUntil || 0)) {
        return Promise.reject(new Error(gameState.youtubeFailureReason || 'YouTube播放器暂时不可用'));
    }
    if (ytReady && ytPlayer) return Promise.resolve(ytPlayer);
    if (youtubeApiPromise) return youtubeApiPromise;
    youtubeApiPromise = new Promise((resolve, reject) => {
        let tag = null;
        let instance = null;
        let loadFailed = false;
        const fail = message => {
            if (loadFailed) return;
            loadFailed = true;
            clearTimeout(failTimer);
            tag?.remove();
            instance?.destroy?.();
            ytPlayer = null;
            ytReady = false;
            const container = document.getElementById?.('ytPlayerContainer');
            if (container) container.innerHTML = '<div id="ytPlayerEl"></div>';
            gameState.youtubeUnavailableUntil = Date.now() + 60000;
            gameState.youtubeFailureReason = message;
            reject(new Error(message));
        };
        // One bounded initialization shared by all callers; fail the platform once, not each video.
        const failTimer = setTimeout(() => fail('YouTube播放器连接超时，暂时改用其他来源'), 8000);
        const createPlayer = () => {
            if (loadFailed || instance) return;
            try {
                instance = new YT.Player('ytPlayerEl', {
                    height: '360', width: '640',
                    playerVars: { autoplay: 0, controls: 0, disablekb: 1, playsinline: 1, origin: window.location?.origin || '' },
                    events: {
                        onReady: () => {
                            if (loadFailed || ytPlayer !== instance) return;
                            ytReady = true;
                            clearTimeout(failTimer);
                            applyPlayerVolume();
                            resolve(instance);
                        },
                        onStateChange: event => { if (!loadFailed && ytPlayer === instance) onYtStateChange(event); },
                        onError: event => {
                            if (loadFailed || ytPlayer !== instance) return;
                            if (!ytReady) fail('YouTube播放器初始化失败');
                            else onYtError(event);
                        },
                        onAutoplayBlocked: event => { if (!loadFailed && ytPlayer === instance) onYtAutoplayBlocked(event); }
                    }
                });
                ytPlayer = instance;
            } catch { fail('YouTube播放器初始化失败'); }
        };
        if (typeof YT !== 'undefined' && YT.Player) createPlayer();
        else {
            tag = document.createElement('script');
            tag.src = 'https://www.youtube.com/iframe_api';
            window.onYouTubeIframeAPIReady = createPlayer;
            tag.onerror = () => fail('无法连接YouTube播放器，暂时改用其他来源');
            document.head.appendChild(tag);
        }
    }).catch(error => { youtubeApiPromise = null; throw error; });
    return youtubeApiPromise;
}

function onYtError(e) {
    // YouTube error codes: 2=invalid param, 5=HTML5 error, 100=not found, 101/150=not embeddable
    const errorReasons = {
        2: '参数无效',
        5: '播放出错（HTML5播放器问题）',
        100: '视频未找到或已下架',
        101: '视频不允许嵌入播放',
        150: '视频不允许嵌入播放',
        153: '播放器未收到站点来源信息，请刷新页面后重试'
    };
    const reason = errorReasons[e.data] || `播放出错（错误码${e.data}）`;
    if (e.data === 153) {
        gameState.youtubeUnavailableUntil = Date.now() + 60000;
        gameState.youtubeFailureReason = reason;
    }

    // Quiz YouTube fallback — skip this question
    if (quizYT.active) {
        const id = e.target?.getVideoData?.().video_id;
        if (quizYT.paused || (id && id !== quizYT.videoId)) return;
        recoverQuestionAudio(`YouTube播放失败：${reason}`);
        return;
    }

    if (libraryPreviewSession.activeKey && libraryPreviewResult?.source === 'youtube') {
        recoverLibraryPreviewAudio(`YouTube播放失败：${reason}`);
        return;
    }

    // Detail modal full player
    if ($('animeDetailModal').classList.contains('show')) {
        // Embed errors (101/150): auto-switch to iTunes + show YouTube external link
        if ((e.data === 101 || e.data === 150) && gameState.currentSong) {
            const ytLink = $('fpYtLink');
            const ytHref = ytLink?.getAttribute('href') || '';
            const videoId = ytHref.includes('youtube.com/watch?v=') ? ytHref.split('v=')[1]?.split('&')[0] : null;
            stopFullPlayer();
            if (videoId && ytLink) {
                ytLink.href = `https://www.youtube.com/watch?v=${videoId}`;
                ytLink.textContent = 'YouTube源外部链接';
                ytLink.style.display = '';
            }
            const song = gameState.currentSong;
            fetchAudio(song.title, song.artist, song.anime, song.type, null, song).then(result => {
                if (!$('animeDetailModal').classList.contains('show')) return;
                const url = result?.url;
                const playerEl = $('fullPlayer');
                if (!url || url.startsWith('yt:')) {
                    // iTunes also unavailable — keep player visible with YT link only
                    playerEl.style.display = '';
                    $('fpTitle').textContent = `${song.titleCN || song.title} — ${song.artist}`;
                    $('fpSource').textContent = '无试听片段';
                    return;
                }
                playerEl.style.display = '';
                fpUseAudio = true;
                audio.src = url;
                $('fpTitle').textContent = `${song.titleCN || song.title} — ${song.artist}`;
                $('fpSource').textContent = '(试听片段)';
                const fpCover = $('fpCover');
                const fpFallback = $('fpIconBox')?.querySelector('.fp-cover-fallback');
                const detailCoverSrc = $('detailCover')?.src;
                if (fpCover && detailCoverSrc) {
                    fpCover.src = detailCoverSrc;
                    fpCover.style.display = '';
                    if (fpFallback) fpFallback.style.display = 'none';
                }
            });
            notify(`该歌曲暂时无法播放（${reason}），已切换为试听片段`);
            return;
        }
        notify(`该歌曲暂时无法播放（${reason}）`);
        stopFullPlayer();
        return;
    }

    // Fallback
    notify(`播放出错（${reason}）`);
}

function onYtAutoplayBlocked() {
    if (quizYT.active) {
        gameState.isPlaying = false;
        setQuizMediaState('awaiting-play', '浏览器需要确认播放 · 点击播放按钮');
    } else if (libraryPreviewSession.activeKey && libraryPreviewResult?.source === 'youtube') {
        clearTimeout(libraryPreviewTimer);
        libraryPreviewState = 'ready';
        updateLibraryPreviewUI();
    }
}

function onYtStateChange(e) {
    // Quiz YouTube fallback — update quiz player UI
    if (quizYT.active) {
        const id = e.target?.getVideoData?.().video_id;
        if (id && quizYT.videoId && id !== quizYT.videoId) return;
        if (quizYT.paused && (e.data === YT.PlayerState.BUFFERING || e.data === YT.PlayerState.PLAYING)) {
            ytPlayer?.pauseVideo?.();
            return;
        }
        if (e.data === YT.PlayerState.PLAYING) {
            setQuizMediaState('playing', '正在播放 · YouTube源');
            $('playIcon').innerHTML = '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>';
            gameState.isPlaying = true;
            $('visualizer').classList.remove('hidden');
            startQuizProgress();
        } else if (e.data === YT.PlayerState.ENDED) {
            clearQuizMediaTimeout();
            gameState.isPlaying = false;
            setQuizMediaState('ready', '播放结束 · YouTube源');
            $('visualizer').classList.add('hidden');
            $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
        } else if (e.data === YT.PlayerState.BUFFERING) {
            gameState.isPlaying = true; // keep pause available while the stream buffers
            setQuizMediaState('buffering', '正在缓冲 · YouTube源');
            // Repeated BUFFERING events must not keep extending a stalled start.
            if (!quizYT.waiting) {
                quizYT.waiting = true;
                armQuizMediaTimeout('YouTube持续缓冲超时', 10000, true);
            }
        } else if (e.data === YT.PlayerState.PAUSED || e.data === YT.PlayerState.CUED) {
            gameState.isPlaying = false;
            clearTimeout(quizYT.timer);
            stopQuizProgress();
            $('visualizer').classList.add('hidden');
            $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
            setQuizMediaState((ytPlayer?.getCurrentTime?.() || 0) > 0 ? 'ready' : 'awaiting-play',
                (ytPlayer?.getCurrentTime?.() || 0) > 0 ? '已暂停 · YouTube源' : '播放器已就绪 · 点击播放');
        }
        return; // Don't also update full player / music player
    }

    if (libraryPreviewSession.activeKey && libraryPreviewResult?.source === 'youtube') {
        if (e.data === YT.PlayerState.PLAYING) {
            clearTimeout(libraryPreviewTimer);
            libraryPreviewState = 'playing';
            recordLocalAudioCheck(libraryPreviewSong, 'played', 'youtube');
            noteSourceSuccess(libraryPreviewSong, 'youtube');
            updateLibraryTrackStatus(libraryPreviewSong);
        } else if (e.data === YT.PlayerState.ENDED) {
            clearTimeout(libraryPreviewTimer);
            libraryPreviewState = 'ended';
        } else if (e.data === YT.PlayerState.PAUSED && libraryPreviewState === 'playing') {
            clearTimeout(libraryPreviewTimer);
            libraryPreviewState = 'paused';
        }
        updateLibraryPreviewUI();
        return;
    }

    // Update detail modal player UI (only in YouTube mode)
    if (fpUseAudio) return;
    const icon = $('fpPlayIcon');
    const wave = $('fpWave');
    if (icon) {
        if (e.data === YT.PlayerState.PLAYING) {
            icon.innerHTML = '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>';
            if (wave) wave.classList.add('active');
            startFpProgress();
        } else {
            icon.innerHTML = '<path d="M8 5v14l11-7z"/>';
            if (wave) wave.classList.remove('active');
            stopFpProgress();
        }
    }

}

function startFpProgress() {
    stopFpProgress();
    fpProgressInterval = setInterval(() => {
        if (!ytPlayer || !ytPlayer.getCurrentTime) return;
        const cur = ytPlayer.getCurrentTime();
        const dur = ytPlayer.getDuration();
        if (dur > 0) {
            const pct = (cur / dur * 100) + '%';
            $('fpProgressFill').style.width = pct;
            $('fpProgressDot').style.left = pct;
            $('fpCurrent').textContent = formatTime(cur);
            $('fpDuration').textContent = formatTime(dur);
        }
    }, 500);
}

function stopFpProgress() {
    if (fpProgressInterval) { clearInterval(fpProgressInterval); fpProgressInterval = null; }
}

function startFpAudioProgress() {
    stopFpAudioProgress();
    fpAudioInterval = setInterval(() => {
        if (audio.duration) {
            const pct = (audio.currentTime / audio.duration * 100) + '%';
            $('fpProgressFill').style.width = pct;
            $('fpProgressDot').style.left = pct;
            $('fpCurrent').textContent = formatTime(audio.currentTime);
        }
    }, 250);
}

function stopFpAudioProgress() {
    if (fpAudioInterval) { clearInterval(fpAudioInterval); fpAudioInterval = null; }
}

function formatTime(s) {
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return m + ':' + (sec < 10 ? '0' : '') + sec;
}

async function searchYouTube(query, song) {
    const cacheKey = JSON.stringify([query, song.title, song.anime, song.artist, song.type]);
    const cached = youtubeCache.get(cacheKey);
    if (cached) return cached;

    // Try each key until one works
    const tried = new Set();
    while (tried.size < YT_API_KEYS.length) {
        const idx = ytKeyIndex;
        if (tried.has(idx)) {
            ytKeyIndex = (ytKeyIndex + 1) % YT_API_KEYS.length;
            continue;
        }
        tried.add(idx);
        if (ytKeyExhausted.has(idx)) {
            ytKeyIndex = (ytKeyIndex + 1) % YT_API_KEYS.length;
            continue;
        }
        const key = YT_API_KEYS[idx];
        // Per-attempt timeout — a hung request used to stall the whole fallback chain
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), YT_TIMEOUT);
        try {
            const res = await fetch(
                `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoCategoryId=10&videoEmbeddable=true&videoSyndicated=true&maxResults=5&q=${encodeURIComponent(query)}&key=${key}`,
                { signal: controller.signal }
            );
            clearTimeout(timeoutId);
            if (res.status === 403 || res.status === 429) {
                console.warn('[YT] Key #' + idx + ' quota exceeded, switching...');
                ytKeyExhausted.add(idx);
                ytKeyIndex = (ytKeyIndex + 1) % YT_API_KEYS.length;
                continue;
            }
            const data = await res.json();
            const candidates = (data.items || []).filter(item => item.id?.videoId).map(item => ({
                source: 'youtube', videoId: item.id.videoId, title: item.snippet?.title || '',
                artist: item.snippet?.channelTitle || ''
            }));
            const videoId = rankAudioCandidates(song, candidates, { requireRelation: true })[0]?.videoId || null;
            if (videoId) youtubeCache.set(cacheKey, videoId);
            return videoId;
        } catch (e) {
            clearTimeout(timeoutId);
            console.error('[YT] searchYouTube failed:', e);
            // Network error — try next key
            ytKeyIndex = (ytKeyIndex + 1) % YT_API_KEYS.length;
        }
    }
    console.error('[YT] All keys exhausted or failed');
    return null;
}

// Quiz searches inspect multiple videos. Search's embeddable filter is useful,
// but the player can still reject a video later (Content ID / platform policy).
async function searchQuizYouTubeCandidates(song, signal = null) {
    const queries = audioSearchQueries(song).youtube;
    // Run all queries in parallel (was a serial nested loop), each rotating keys independently.
    const runOne = async (query) => {
        const tried = new Set();
        while (tried.size < YT_API_KEYS.length) {
            if (signal?.aborted) return [];
            const idx = ytKeyIndex;
            ytKeyIndex = (ytKeyIndex + 1) % YT_API_KEYS.length;
            if (tried.has(idx)) continue;
            tried.add(idx);
            if (ytKeyExhausted.has(idx)) continue;
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), YT_TIMEOUT);
            try {
                const key = YT_API_KEYS[idx];
                const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
                const response = await fetch(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=10&q=${encodeURIComponent(query)}&key=${key}`, { signal: requestSignal });
                if (response.status === 403 || response.status === 429) { ytKeyExhausted.add(idx); continue; }
                if (!response.ok) return [];
                const items = (await response.json()).items || [];
                const ids = items.map(item => item.id?.videoId).filter(Boolean);
                if (!ids.length) return [];
                const details = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=status&id=${ids.join(',')}&key=${key}`, { signal: requestSignal });
                if (!details.ok) return [];
                const status = new Map(((await details.json()).items || []).map(item => [item.id, item.status?.embeddable]));
                return items.filter(item => item.id?.videoId && status.get(item.id.videoId) === true)
                    .map(item => ({ source: 'youtube', videoId: item.id.videoId, title: item.snippet?.title || '',
                        artist: item.snippet?.channelTitle || '', embeddable: true }));
            } catch (error) {
                if (signal?.aborted) return [];
                console.warn('[YT] quiz search failed:', error);
                return [];
            } finally { clearTimeout(timeout); }
        }
        return [];
    };
    const settled = await settleWithin(Promise.all(queries.map(runOne)), YT_SEARCH_BUDGET, []);
    // Merge across queries, dedupe by videoId, then return the scored/ordered matches.
    const seen = new Set();
    const all = [];
    for (const list of (settled || [])) {
        for (const c of (list || [])) {
            if (!seen.has(c.videoId)) { seen.add(c.videoId); all.push(c); }
        }
    }
    return rankAudioCandidates(song, all);
}

// =====================================================================
// Bilibili Search & Audio
// =====================================================================

function normalizeBiliText(value) {
    return String(value || '').normalize('NFKC').toLowerCase()
        .replace(/[\p{P}\p{S}\s]/gu, '');
}

function biliTitleMatches(videoTitle, aliases) {
    const normalizedVideo = normalizeBiliText(videoTitle);
    return aliases.some(alias => {
        const normalizedAlias = normalizeBiliText(alias);
        return normalizedAlias.length > 1 && normalizedVideo.includes(normalizedAlias);
    });
}

async function searchBilibili(anime, title, artist = '', type = '', aliases = {}, signal = null) {
    if (signal?.aborted) return null;
    // Cache key: anime + type are primary differentiators
    const animeAliases = [...new Set([anime, aliases.animeCN, aliases.animeNative].filter(Boolean))];
    const titleAliases = [...new Set([title, aliases.titleCN].filter(Boolean))];
    const artistAliases = [artist, ...(Array.isArray(aliases.artistAliases) ? aliases.artistAliases : [])];
    const cacheKey = `${animeAliases.join('/')}|${type}|${titleAliases.join('/')}|${artistAliases.join('/')}`.toLowerCase().trim();
    const cached = bilibiliCache.get(cacheKey);
    if (cached) return cached;

    async function trySearch(query) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), BILI_TIMEOUT);
        try {
            const resp = await fetch(
                `${window.BILI_WORKER_URL}/api/search?q=${encodeURIComponent(query)}`,
                { signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal }
            );
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const data = await resp.json();
            if (!data.results?.length) return [];
            const COLLECTION_KW = ['合集', '主题曲合集', '精选集', 'mix', 'medley', 'nonstop', '串烧', '联唱'];
            return data.results.filter(r => {
                if (r.duration > 600 || r.duration < 25) return false;
                const normalizedTitle = String(r.title || '').toLowerCase();
                return !COLLECTION_KW.some(keyword => normalizedTitle.includes(keyword));
            });
        } finally {
            clearTimeout(timeoutId);
        }
    }

    function scoreResult(r) {
        // B站-specific relevance ranking, used ONLY to pick which B站 results are returned.
        // The global scoreAudioCandidate owns identity/relation evidence (exact title/anime/
        // artist/type), so these are kept small tiebreakers to avoid double-amplifying the same
        // evidence; B站-specific signals (play count, duration) are the primary ordering.
        let s = 0;
        const videoTitle = r.title || '';
        const normalizedVideo = normalizeBiliText(videoTitle);
        if (biliTitleMatches(videoTitle, animeAliases)) s += 20;
        if (biliTitleMatches(videoTitle, artistAliases)) s += 12;
        const tp = (type || '').toUpperCase();
        if (tp && ['OP', 'ED'].includes(tp) && normalizedVideo.includes(tp.toLowerCase())) s += 10;
        // B站 quality / popularity
        if (r.play > 1000000) s += 25;
        else if (r.play > 100000) s += 18;
        else if (r.play > 10000) s += 10;
        else if (r.play > 1000) s += 5;
        if (r.duration >= 60 && r.duration <= 360) s += 10;
        return s;
    }

    try {
        const typeLabel = (type || '').toUpperCase();
        const queries = audioSearchQueries({ anime, animeCN: aliases.animeCN, animeNative: aliases.animeNative,
            title, titleCN: aliases.titleCN, artist, type });
        const candidates = [];
        const seen = new Set();
        let lastError = null;
        const searches = await Promise.allSettled(queries.bilibili.map(
            query => settleWithin(trySearch(query), BILI_QUERY_BUDGET, [])
        ));
        if (signal?.aborted) return null;
        for (const search of searches) {
            if (search.status === 'rejected') { lastError = search.reason; continue; }
            for (const result of search.value) {
                if (!seen.has(result.bvid)) { candidates.push(result); seen.add(result.bvid); }
            }
        }
        if (!candidates.length) {
            if (lastError) throw lastError;
            return null;
        }

        const scored = candidates.map(r => ({
            ...r, _score: scoreResult(r)
        }));
        scored.sort((a, b) => b._score - a._score);
        // Reject wrong versions and unrelated recordings before the five-item shortlist.
        const identitySong = { title, titleCN: aliases.titleCN, anime, animeCN: aliases.animeCN,
            animeNative: aliases.animeNative, artist, artistAliases, type };
        const viable = rankAudioCandidates(identitySong, scored.map(candidate => ({
            ...candidate, source: 'bilibili', artist: candidate.author || ''
        })), { requireRelation: true });
        if (!viable.length) {
            console.log('[Bili] Rejected: no candidate passed title/context matching');
            return null;
        }

        const best = viable[0];
        best._alternates = viable.slice(1, 5).map(candidate => ({ ...candidate, _alternates: undefined }));
        bilibiliCache.set(cacheKey, best);
        return best;
    } catch (e) {
        if (signal?.aborted) return null;
        console.error('[Bili] searchBilibili:', e);
        // 区分：代理不可达（网络/超时）vs 其他失败；不可达时记录状态供提示分级
        if (e.name === 'AbortError' || e.name === 'TypeError') {
            biliProxyState.down = true;
            biliProxyState.reason = 'proxy-down';
        } else {
            biliProxyState.reason = 'no-result';
        }
        return null;
    }
}

async function getBilibiliAudioUrl(bvid, signal = null, timeoutMs = BILI_TIMEOUT) {
    if (signal?.aborted) return null;
    const cached = bilibiliAudioCache.get(bvid);
    if (cached) return cached;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const resp = await fetch(
            `${window.BILI_WORKER_URL}/api/search?bvid=${encodeURIComponent(bvid)}`,
            { signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal }
        );
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const data = await resp.json();
        // 代理可达但取流失败（如境外 Vercel 被 B站风控返回 no audio stream）→ 引导用户用本地代理
        if (data.error) {
            biliProxyState.down = true;
            biliProxyState.reason = 'no-stream';
            return null;
        }
        if (!data.url) return null;
        const result = { url: data.url, duration: data.duration, backupUrl: data.backupUrl || null };
        bilibiliAudioCache.set(bvid, result);
        return result;
    } catch (e) {
        if (signal?.aborted || (controller.signal.aborted && timeoutMs < BILI_TIMEOUT)) return null;
        console.error('[Bili] getBilibiliAudioUrl:', e);
        if (e.name === 'AbortError' || e.name === 'TypeError') {
            biliProxyState.down = true;
            biliProxyState.reason = 'proxy-down';
        } else {
            biliProxyState.reason = 'no-result';
        }
        return null;
    } finally {
        clearTimeout(timeoutId);
    }
}

// Mirror the detail modal's cover image onto the full-player icon (with SVG fallback)
function syncFpCover() {
    const fpCover = $('fpCover');
    const fpFallback = $('fpIconBox')?.querySelector('.fp-cover-fallback');
    const detailCoverSrc = $('detailCover')?.src;
    if (fpCover && detailCoverSrc) {
        fpCover.src = detailCoverSrc;
        fpCover.style.display = '';
        if (fpFallback) fpFallback.style.display = 'none';
    } else if (fpCover) {
        fpCover.style.display = 'none';
        if (fpFallback) fpFallback.style.display = '';
    }
}

async function searchAndLoadFullSong(song) {
    const playerEl = $('fullPlayer');
    if (!playerEl) return;
    playerEl.style.display = 'none';
    stopFpProgress();
    fpUseAudio = false;
    $('fpProgressFill').style.width = '0%';
    $('fpProgressDot').style.left = '0%';
    $('fpCurrent').textContent = '0:00';
    $('fpDuration').textContent = '0:00';
    const wave = $('fpWave');
    if (wave) wave.classList.remove('active');

    const lastAudio = song.origin === 'personal' ? await personalTracks.audio(song) : gameState.lastAudioResult;
    if (song.origin === 'personal' && !lastAudio) return;
    if (lastAudio && ['local', 'bilibili'].includes(lastAudio.source)) {
        if (!$('animeDetailModal').classList.contains('show')) return;
        const biliUrl = lastAudio.url;
        playerEl.style.display = '';
        fpUseAudio = true;
        audio.src = biliUrl;
        $('fpTitle').textContent = `${song.titleCN || song.title} — ${song.artist}`;
        $('fpSource').textContent = '(' + sourceLabel(lastAudio.source) + ')';
        const yl = $('fpYtLink'); if (yl) yl.style.display = 'none';
        return;
    }

    let videoId = null;

    // Get a videoId regardless of ytReady — always search so we can at least show a YT link
    if (lastAudio && lastAudio.source === 'youtube' && lastAudio.ytVideoId) {
        videoId = lastAudio.ytVideoId;
    } else {
        let query;
        if (lastAudio && lastAudio.source === 'itunes' && lastAudio.itunesTrack) {
            query = `${lastAudio.itunesTrack} ${lastAudio.itunesArtist || ''} ${song.anime}`;
        } else {
            const romaji = $('detailRomaji')?.textContent || '';
            query = `${romaji || song.title} ${song.anime} ${song.type}`;
        }
        $('fpTitle').textContent = '正在搜索...';
        videoId = await searchYouTube(query, song);
    }

    if (videoId) {
        try { await ensureYouTubeAPI(); }
        catch (error) { console.warn('[YT] Full song player unavailable:', error); }
    }

    // YouTube found AND player is ready → play embedded (desktop)
    if (videoId && ytPlayer && ytReady) {
        if (!$('animeDetailModal').classList.contains('show')) return;
        playerEl.style.display = '';
        $('fpTitle').textContent = `${song.titleCN || song.title} — ${song.artist}`;
        $('fpSource').textContent = '';
        const yl = $('fpYtLink'); if (yl) { yl.href = `https://www.youtube.com/watch?v=${videoId}`; yl.style.display = 'none'; }
        syncFpCover();
        ytPlayer.cueVideoById(videoId);
        return;
    }

    // YouTube found but player not ready → fall back to iTunes + show YT link (mobile)
    // YouTube not found → fall back to iTunes only
    if (!$('animeDetailModal').classList.contains('show')) return;

    const ytLinkEl = $('fpYtLink');
    if (ytLinkEl && videoId) {
        ytLinkEl.href = `https://www.youtube.com/watch?v=${videoId}`;
        ytLinkEl.style.display = '';
    } else if (ytLinkEl) {
        ytLinkEl.style.display = 'none';
    }

    $('fpTitle').textContent = '正在搜索试听...';
    const audioResult = await fetchAudio(song.title, song.artist, song.anime);
    const previewUrl = audioResult?.url;
    if (!previewUrl || previewUrl.startsWith('yt:')) {
        if (!$('animeDetailModal').classList.contains('show')) return;
        $('fpTitle').textContent = '未找到可播放的歌曲';
        notify('未找到该歌曲的音频，请试试其他歌曲');
        return;
    }

    if (!$('animeDetailModal').classList.contains('show')) return;

    // iTunes preview available — use native audio
    playerEl.style.display = '';
    fpUseAudio = true;
    $('fpTitle').textContent = `${song.titleCN || song.title} — ${song.artist}`;
    $('fpSource').textContent = '(试听片段)';
    syncFpCover();
    audio.src = previewUrl;
    // Show duration once loaded
    const showDur = () => {
        if (audio.duration && isFinite(audio.duration)) {
            $('fpDuration').textContent = formatTime(audio.duration);
        } else {
            setTimeout(showDur, 200);
        }
    };
    showDur();
}

function toggleFullPlay() {
    // iTunes preview fallback mode
    if (fpUseAudio) {
        if (audio.paused || audio.ended) {
            // Stop YT but don't hide the player
            if (ytPlayer && ytPlayer.stopVideo) ytPlayer.stopVideo();
            stopFpProgress();
            audio.currentTime = 0;
            audio.play().catch(() => notify('喵呜~ 试听播放失败...'));
            $('fpPlayIcon').innerHTML = '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>';
            $('fpWave')?.classList.add('active');
            startFpAudioProgress();
        } else {
            audio.pause();
            $('fpPlayIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
            $('fpWave')?.classList.remove('active');
            stopFpAudioProgress();
        }
        return;
    }

    // YouTube mode (default)
    if (!ytPlayer || !ytReady) { notify('播放器加载中，请稍后再试'); return; }
    const state = ytPlayer.getPlayerState();
    if (state === YT.PlayerState.PLAYING) {
        ytPlayer.pauseVideo();
    } else {
        audio.pause();
        gameState.isPlaying = false;
        $('visualizer').classList.add('hidden');
        $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
        ytPlayer.playVideo();
    }
}

function stopFullPlayer() {
    if (fpUseAudio) {
        audio.pause();
        stopFpAudioProgress();
    }
    if (ytPlayer && ytPlayer.stopVideo) ytPlayer.stopVideo();
    stopFpProgress();
    fpUseAudio = false;
    const icon = $('fpPlayIcon');
    if (icon) icon.innerHTML = '<path d="M8 5v14l11-7z"/>';
    const wave = $('fpWave');
    if (wave) wave.classList.remove('active');
    const dot = $('fpProgressDot');
    if (dot) dot.style.left = '0%';
    const playerEl = $('fullPlayer');
    if (playerEl) playerEl.style.display = 'none';
}

// Progress bar click to seek
document.addEventListener('click', (e) => {
    const bar = e.target.closest('#fpProgress');
    if (!bar) return;
    const rect = bar.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    if (fpUseAudio) {
        if (!audio.duration) return;
        audio.currentTime = pct * audio.duration;
        $('fpProgressFill').style.width = (pct * 100) + '%';
        $('fpProgressDot').style.left = (pct * 100) + '%';
    } else if (ytPlayer && ytPlayer.getDuration) {
        ytPlayer.seekTo(pct * ytPlayer.getDuration(), true);
        $('fpProgressFill').style.width = (pct * 100) + '%';
        $('fpProgressDot').style.left = (pct * 100) + '%';
    }
});

// Shared volume control for native audio and YouTube
const PLAYER_VOLUME_KEY = 'player_volume_v1';
let playerVolume = (() => {
    try {
        const raw = localStorage.getItem(PLAYER_VOLUME_KEY);
        if (raw === null || raw === '') return 50;
        const saved = Number(raw);
        return Number.isFinite(saved) && saved >= 0 && saved <= 100 ? saved : 50;
    } catch { return 50; }
})();
function toggleVolumeSlider() {
    const slider = $('fpVolSlider');
    if (slider) slider.classList.toggle('open');
}

function applyPlayerVolume() {
    audio.volume = playerVolume / 100;
    $('libraryPreviewAudio').volume = playerVolume / 100;
    if (ytPlayer && ytPlayer.setVolume) ytPlayer.setVolume(playerVolume);
    for (const id of ['volSlider', 'fpVolRange', 'libraryVolRange']) {
        const slider = $(id);
        if (slider) slider.value = String(playerVolume);
    }
    const value = $('volValue');
    if (value) value.textContent = `${playerVolume}%`;
    updateVolIcon();
}

function setPlayerVolume(value) {
    const numeric = Number(value);
    playerVolume = Math.max(0, Math.min(100, Number.isFinite(numeric) ? Math.round(numeric) : 50));
    try { localStorage.setItem(PLAYER_VOLUME_KEY, String(playerVolume)); } catch {}
    applyPlayerVolume();
}

function updateVolIcon() {
    const muted = playerVolume === 0;
    const low = playerVolume < 50;
    const svgMuted = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>';
    const svgLow = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>';
    const svgHigh = '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/>';
    const svg = muted ? svgMuted : (low ? svgLow : svgHigh);
    const icon = $('fpVolIcon');
    if (icon) icon.innerHTML = svg;
}

applyPlayerVolume();

// =====================================================================
// Custom Song Library (Bangumi Import)
// =====================================================================
const CUSTOM_SONGS_KEY = 'custom_songs_v1';

// Storage may be blocked by browser privacy settings, even on first access.
const personalTracks = (() => {
    try { return createPersonalTracks(localStorage); }
    catch {
        return createPersonalTracks({
            getItem: () => null,
            setItem() { throw new Error('浏览器已限制本站存储，无法保存个人曲库。'); }
        });
    }
})();
let _customSongsCache = null;

function getCustomSongs(includePersonal = false) {
    if (includePersonal) return getCustomSongs().concat(personalTracks.playable());
    if (_customSongsCache) return _customSongsCache;
    try { _customSongsCache = JSON.parse(localStorage.getItem(CUSTOM_SONGS_KEY) || '[]'); }
    catch (e) {
        if (e.name !== 'SecurityError') console.error('[CustomSongs] getCustomSongs:', e);
        _customSongsCache = [];
    }
    return _customSongsCache;
}

function setCustomSongs(songs) {
    localStorage.setItem(CUSTOM_SONGS_KEY, JSON.stringify(songs));
    _customSongsCache = songs;
    updateFilterCount();
    updateCustomSongsUI();
    if (!$('v-library').classList.contains('hidden')) renderLibrary();
}

function removeCustomSong(index) {
    const songs = getCustomSongs();
    songs.splice(index, 1);
    setCustomSongs(songs);
}

function getAllSongs() {
    return [...builtinSongs, ...getCustomSongs(true)];
}

function getFilteredSongs() {
    const customSongs = getCustomSongs(true);
    if (filterState.source === 'ranked') {
        const pool = rankedSongs(buildRankingCatalog(), filterState.ranked);
        return filterWatchedSongs(pool.filter(song => !filterState.types.size || filterState.types.has(song.type)),
            getWatchedAnimeKeys(), filterState.watchedOnly);
    }
    if (filterState.source?.startsWith('preset:')) {
        const pool = PRESET_POOLS[getPresetId(filterState.source)] || [];
        return filterWatchedSongs(pool.filter(song => !filterState.types.size || filterState.types.has(song.type)),
            getWatchedAnimeKeys(), filterState.watchedOnly);
    }
    if (filterState.source === 'mix') {
        const mixed = selectMixedSongs({ legacy: SONGS.filter(song => builtinSongs.includes(song)), seasons: QUARTER_CATALOG, imported: customSongs,
            watchedKeys: getWatchedAnimeKeys(), animeKey, mix: filterState.mix });
        return filterWatchedSongs(mixed.filter(song => !filterState.types.size || filterState.types.has(song.type)),
            getWatchedAnimeKeys(), filterState.watchedOnly);
    }
    const builtinCount = builtinSongs.length;
    const all = [...builtinSongs, ...customSongs];
    const filtered = all.filter((s, index) => {
        if (filterState.types.size > 0 && !filterState.types.has(s.type)) return false;
        const custom = index >= builtinCount;
        if (filterState.source === 'builtin' && custom) return false;
        if (filterState.source === 'custom' && !custom) return false;
        if (filterState.source === 'legacy' && !SONGS.includes(s)) return false;
        if (filterState.source?.startsWith('season:') &&
            (custom || !QUARTER_CATALOG[filterState.source.slice(7)]?.includes(s))) return false;
        return true;
    });
    return filterWatchedSongs(filtered, getWatchedAnimeKeys(), filterState.watchedOnly);
}

// Anti-repeat question selection: prioritize songs least recently presented.
const PLAYED_GAMES_KEY = 'played_games_v1';
const RECENT_GAME_COUNT = 5;

function loadRecentGames() {
    try {
        const v = JSON.parse(localStorage.getItem(PLAYED_GAMES_KEY));
        if (!Array.isArray(v)) return [];
        return v.filter(g => Array.isArray(g) && g.length).slice(-RECENT_GAME_COUNT);
    } catch { return []; }
}

function saveRecentGames(games) {
    try { localStorage.setItem(PLAYED_GAMES_KEY, JSON.stringify(games.slice(-RECENT_GAME_COUNT))); } catch {}
}

function buildPlaylist(pool, n) {
    pool = uniqueChallengePool(pool);
    // Accept raw title/anime keys written by older versions and backups.
    const oldKeys = new Map(pool.map(song => [`${song.title}|${song.anime}`, challengeTrackKey(song)]));
    const history = loadRecentGames().flat().map(key => oldKeys.get(key) ?? key);
    const positions = new Map(history.map((key, index) => [key, index]));
    const lastPlayed = history.at(-1);
    const priority = song => positions.get(challengeTrackKey(song)) ?? -1;
    const picks = shuffle(shuffle(pool).sort((a, b) => priority(a) - priority(b)).slice(0, n));
    if (picks.length > 1 && challengeTrackKey(picks[0]) === lastPlayed) {
        const alternate = 1 + Math.floor(Math.random() * (picks.length - 1));
        [picks[0], picks[alternate]] = [picks[alternate], picks[0]];
    }
    return picks;
}

function recordPresentedQuestion() {
    const key = challengeTrackKey(gameState.currentSong);
    const round = gameState.recentQuestions;
    if (round.includes(key)) return;
    const games = loadRecentGames();
    const previous = games.at(-1);
    if (previous?.length === round.length && round.every((item, i) => item === previous[i])) games.pop();
    round.push(key);
    saveRecentGames([...games, round]);
}

// Fetch Bangumi index and match published themes by exact Bangumi subject ID.
async function importFromBangumi(indexId) {
    const status = $('importStatus'), progress = $('importProgress'), wrapper = $('importProgressWrapper');
    status.textContent = '正在读取 Bangumi 目录…';
    progress.style.width = '0%';
    wrapper.style.display = 'block';
    try {
        const subjects = await fetchBangumiIndex(indexId);
        if (!subjects.length) { status.textContent = '这个目录里没有动画条目。'; return; }
        const bySubject = new Map();
        for (const song of builtinSongs) {
            if (!song.bangumiId || !['OP', 'ED'].includes(song.type)) continue;
            if (!bySubject.has(song.bangumiId)) bySubject.set(song.bangumiId, []);
            bySubject.get(song.bangumiId).push(song);
        }

        const found = [];
        let unmatched = 0;
        for (const [i, anime] of subjects.entries()) {
            status.textContent = `[${i + 1}/${subjects.length}] ${anime.name_cn || anime.name}`;
            const songs = bySubject.get(anime.id) || await searchImportedAnime(anime);
            if (!songs.length) unmatched++;
            for (const song of songs) found.push({ ...song, bangumiId: anime.id, origin: 'bangumi', bangumiIndexId: indexId });
            progress.style.width = ((i + 1) / subjects.length * 100) + '%';
        }
        const existing = getCustomSongs();
        const seen = new Set(existing.map(trackKey));
        const added = found.filter(song => {
            const key = trackKey(song);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
        if (added.length) setCustomSongs([...existing, ...added]);
        const details = [`目录含 ${subjects.length} 部动画`, `新增 ${added.length} 首`];
        if (found.length > added.length) details.push(`跳过重复 ${found.length - added.length} 首`);
        if (unmatched) details.push(`${unmatched} 部未匹配到歌曲`);
        const uncertain = added.filter(song => song._importScore && song._importScore < 80).length;
        if (uncertain) details.push(`${uncertain} 首匹配度较低，建议试听确认`);
        status.textContent = details.join('，') + '。';
        notify(status.textContent);
    } catch (error) {
        status.textContent = error.name === 'TimeoutError' || error instanceof TypeError
            ? '读取 Bangumi 超时或网络不可用，请检查网络后重试。'
            : error.name === 'QuotaExceededError' ? '浏览器存储空间不足，未保存本次导入。'
            : error.message || '导入失败，请稍后重试。';
    } finally {
        wrapper.style.display = 'none';
    }
}

async function searchImportedAnime(anime) {
    const name = anime.name_cn || anime.name;
    let romaji = anime.name || name;
    try {
        const response = await fetch('https://graphql.anilist.co', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: 'query($s:String){Media(search:$s,type:ANIME){title{romaji}}}', variables: { s: anime.name || name } }),
            signal: AbortSignal.timeout(ANILIST_TIMEOUT)
        });
        if (response.ok) romaji = (await response.json()).data?.Media?.title?.romaji || romaji;
    } catch { /* iTunes can also search the native title. */ }
    const songs = await searchItunesForAnime(romaji, name, anime.name);
    await new Promise(resolve => setTimeout(resolve, 300));
    return songs;
}

// Search iTunes for anime OP/ED songs — with scoring to ensure anime relevance
async function searchItunesForAnime(romajiTitle, animeName, jpName) {
    const results = [];
    const seen = new Set();

    function scoreImportResult(r) {
        const c = (r.collectionName || '').toLowerCase();
        const a = (r.artistName || '').toLowerCase();
        const t = (r.trackName || '').toLowerCase();

        let score = 0;

        // Album/collection contains Japanese anime name (key fix — matches iTunes JP metadata)
        const jpn = (jpName || animeName).toLowerCase();
        if (jpn && c.includes(jpn)) score += 50;
        // Also check Chinese name as fallback
        const cn = animeName.toLowerCase();
        if (cn !== jpn && cn && c.includes(cn)) score += 50;
        // Romaji title in collection
        const rt = romajiTitle.toLowerCase();
        if (rt && c.includes(rt)) score += 30;

        // Track name looks like a real song
        if (t.length >= 3 && !/^[a-z0-9_\-\.]+$/.test(t)) score += 10;

        // Known anime music artists
        const knownAnimeArtists = ['lisa', 'aimer', 'yoasobi', 'eve', 'yorushika', 'ヨルシカ',
            'kenshi yonezu', '米津玄師', 'official髭男dism', 'king gnu', 'yama', 'milet',
            'reona', '藍井エイル', 'eir aoi', 't.m.revolution', 'flow', 'granrodeo',
            'spyair', 'burnout syndromes', 'kana-boon', 'myth & roid', 'sawanohiroyuki',
            '澤野弘之', '梶浦由記', 'fictionjunction', 'supercell', 'claris', "l'arc~en~ciel",
            'nana mizuki', '水樹奈々', 'maaya sakamoto', '坂本真綾', 'minori chihara', '茅原実里'];
        for (const known of knownAnimeArtists) {
            if (a.includes(known) || known.includes(a)) { score += 20; break; }
        }

        return score;
    }

    function crossValidateAnime(r, animeName, jpName) {
        const t = (r.trackName || '').toLowerCase();
        const c = (r.collectionName || '').toLowerCase();
        const targets = [
            (animeName || '').toLowerCase(),
            (jpName || '').toLowerCase()
        ].filter(Boolean);
        for (const target of targets) {
            if (t.includes(target) || c.includes(target)) return true;
            // Also check 3-char substrings for partial name matching (e.g. "咒術" from "咒術廻戦")
            for (let i = 0; i < target.length - 2; i++) {
                const sub = target.substring(i, i + 3);
                if (t.includes(sub) || c.includes(sub)) return true;
            }
        }
        return false;
    }

    // Search with Japanese name (best results on iTunes JP) + romaji as fallback
    const searchTerms = jpName ? [jpName, `${romajiTitle} anime`, romajiTitle] : [`${romajiTitle} anime`, romajiTitle];
    for (const term of searchTerms) {
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), ITUNES_TIMEOUT);
        try {
            const res = await fetch(
                `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=10&country=JP`,
                { signal: controller.signal }
            );
            clearTimeout(tid);
            const data = await res.json();
            const scored = [];
            for (const r of (data.results || [])) {
                const title = r.trackName;
                if (!title || seen.has(title)) continue;
                const s = scoreImportResult(r);
                if (s >= 50 && crossValidateAnime(r, animeName, jpName)) scored.push({ r, score: s });
            }
            scored.sort((a, b) => b.score - a.score);
            for (const { r, score } of scored) {
                const title = r.trackName;
                if (seen.has(title)) continue;
                seen.add(title);
                results.push({
                    title: title,
                    titleCN: title,
                    anime: animeName,
                    artist: r.artistName || 'Unknown',
                    type: guessSongType(title, r),
                    _importScore: score,
                });
            }
            if (results.length >= 5) break;
        } catch (e) { clearTimeout(tid); console.error('[iTunes] searchItunesForAnime:', e); }
    }
    return results.slice(0, 5);
}

// Guess if a song is OP/ED/IN based on its title and iTunes metadata
function guessSongType(title, r) {
    const t = (title || '').toLowerCase();
    // Explicit OP/ED in title
    if (/\bop\b|opening|op\.|\bop\d/i.test(t)) return 'OP';
    if (/\bed\b|ending|ed\.|\bed\d/i.test(t)) return 'ED';
    // Check collection name for OP/ED hints
    const c = ((r?.collectionName) || '').toLowerCase();
    if (/opening|op\.|-op\b/i.test(c)) return 'OP';
    if (/ending|ed\.|-ed\b/i.test(c)) return 'ED';
    return 'OP'; // Default
}

// Export custom songs as JSON file
function exportCustomSongs() {
    const songs = getCustomSongs();
    if (songs.length === 0) { notify('喵~ 还没有自定义歌曲可以导出哦'); return; }
    const blob = new Blob([JSON.stringify(songs, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `anime-quiz-songs-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    notify('已导出自定义曲库啦喵~');
}

let pendingPersonalBackup = null;
function exportPersonalData() {
    try {
        saveGameSettings();
        const document = createPersonalBackup(localStorage);
        const link = window.document.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify(document, null, 2)], { type: 'application/json' }));
        link.download = `anime-song-backup-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        $('personalBackupStatus').textContent = `已导出 · ${describePersonalBackup(document)}`;
    } catch (error) { $('personalBackupStatus').textContent = `无法导出：${error.message}`; }
}
async function readPersonalBackupFile(file) {
    pendingPersonalBackup = null;
    $('personalBackupActions').classList.add('hidden');
    try {
        if (file.size > 5 * 1024 * 1024) throw new Error('文件超过 5 MB，请选择个人数据备份 JSON');
        const document = parsePersonalBackup(await file.text());
        pendingPersonalBackup = document;
        $('personalBackupStatus').textContent = `${describePersonalBackup(document)}。确认后将个人数据恢复到备份时的状态，并刷新页面。建议先导出当前备份。`;
        $('personalBackupActions').classList.remove('hidden');
        $('confirmPersonalRestore').focus();
    } catch (error) { $('personalBackupStatus').textContent = `无法读取：${error.message}。本机数据未改变。`; }
}
function confirmPersonalRestore() {
    if (!pendingPersonalBackup) return;
    try {
        restorePersonalBackup(localStorage, pendingPersonalBackup);
        pendingPersonalBackup = null;
        gameState.audioPrefetch?.cancel(true);
        location.reload();
    } catch (error) { $('personalBackupStatus').textContent = `恢复失败，已尝试恢复原数据：${error.message}`; }
}

// Import custom songs from JSON file
function importCustomSongsFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
        try {
            const songs = JSON.parse(reader.result);
            if (!Array.isArray(songs)) { notify('呜喵~ 文件格式不对呢...'); return; }
            const existing = getCustomSongs();
            const existingKeys = new Set(existing.map(s => s.title + '|' + s.anime));
            let added = 0;
            for (const s of songs) {
                const song = normalizeImportedSong(s);
                if (!song) continue;
                const key = song.title + '|' + song.anime;
                if (existingKeys.has(key)) continue;
                existing.push(song);
                existingKeys.add(key);
                added++;
            }
            setCustomSongs(existing);
            notify(`导入成功喵！新增了 ${added} 首歌曲~`);
        } catch (e) { console.error('[Import] importCustomSongsFile:', e); notify('呜喵~ 文件解析失败了...'); }
    };
    reader.readAsText(file);
}

// Update custom songs list in settings UI
function updateCustomSongsUI() {
    const list = $('customSongsList');
    if (!list) return;
    const songs = getCustomSongs();
    if (songs.length === 0) {
        list.innerHTML = '<div class="bangumi-empty">喵~ 还没有自定义歌曲呢</div>';
        return;
    }
    list.innerHTML = '<div class="bangumi-song-count">共 ' + songs.length + ' 首</div>' + songs.map((s, i) => `
        <div class="bangumi-song-row">
            <div class="bangumi-song-info">
                <div class="bangumi-song-title">${escapeHTML(s.titleCN || s.title)}</div>
                <div class="bangumi-song-anime">${escapeHTML(s.anime)}</div>
            </div>
            <button class="bangumi-song-remove" type="button" data-del-custom="${i}" aria-label="移除 ${escapeHTML(s.titleCN || s.title)}">✕</button>
        </div>
    `).join('');
}

// Best-match logic for Bangumi search results
function pickBestBGMResult(list, animeName) {
    if (!list || list.length === 0) return null;
    // Filter to anime only (type=2)
    const animeOnly = list.filter(x => x.type === 2);
    const pool = animeOnly.length > 0 ? animeOnly : list;

    // Helper: is this a main series entry (not a sequel/special/movie)?
    const SEASON_RE = /第.季|第.期|S\d|Season|剧场版|Movie|OVA|OAD|总集篇|特别篇|Mother|Final|前篇|后篇|先行/;
    const isMainSeries = x => !SEASON_RE.test(x.name_cn || '') && !SEASON_RE.test(x.name || '');

    // Helper: check name fields (both cn and jp)
    const nameCn = x => x.name_cn || '';
    const nameJp = x => x.name || '';

    // 1. Exact match (Chinese or Japanese)
    let best = pool.find(x => nameCn(x) === animeName || nameJp(x) === animeName);
    if (best) return best;

    // 2. Contains match in either name field, prefer main series
    const contains = pool
        .filter(x => nameCn(x).includes(animeName) || nameJp(x).includes(animeName) ||
                     animeName.includes(nameCn(x)) || animeName.includes(nameJp(x)))
        .sort((a, b) => {
            const aMain = isMainSeries(a) ? 0 : 1;
            const bMain = isMainSeries(b) ? 0 : 1;
            if (aMain !== bMain) return aMain - bMain;
            // Prefer shorter name (closer match)
            return (nameCn(a) || nameJp(a)).length - (nameCn(b) || nameJp(b)).length;
        });
    if (contains.length > 0) return contains[0];

    // 3. Fallback to first result
    return pool[0];
}

// Search Bangumi for anime
async function searchBangumi(keyword) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), BANGUMI_TIMEOUT);
    try {
        const res = await fetch(`https://api.bgm.tv/search/subject/${encodeURIComponent(keyword)}?limit=10&type=2`, {
            headers: { 'User-Agent': 'AnimeQuiz/1.0' },
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        const data = await res.json();
        return data.list || [];
    } catch (e) { clearTimeout(timeoutId); console.error('[Bangumi] searchBangumiTV:', e); return []; }
}

// Search AniList for anime
async function searchAniList(animeName) {
    const query = `query ($search: String) {
        Media(search: $search, type: ANIME) {
            title { romaji }
            coverImage { large }
            id
        }
    }`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), ANILIST_TIMEOUT);
    try {
        const res = await fetch('https://graphql.anilist.co', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query, variables: { search: animeName } }),
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        const data = await res.json();
        return data.data?.Media || null;
    } catch (e) { clearTimeout(timeoutId); console.error('[AniList] searchAniList:', e); return null; }
}

// Known alternative names for Bangumi search (animeName → better search term)
const ANIME_ALT_NAMES = {
    '推しの子': '我推的孩子',
    'EVA': '新世纪福音战士',
    'Angel Beats!': 'Angel Beats',
    'Fate/Zero': 'Fate Zero',
    'Fate/stay night': 'Fate stay night',
    'LoveLive!': 'Love Live School idol',
    'LoveLive! Sunshine!!': 'ラブライブ Sunshine',
    'Free!': 'Free 男子游泳部',
    '绊のAllelle': '绊のアリル',
};

function setBangumiDetailLink(link, song, resolvedId) {
    const validId = id => Number.isSafeInteger(id) && id > 0;
    let id = song.bangumiId;
    if (!validId(id) && song.anilistId) {
        id = builtinSongs.find(item => item.anilistId === song.anilistId && validId(item.bangumiId))?.bangumiId;
    }
    if (!validId(id)) id = resolvedId;
    const direct = validId(id);
    const text = direct ? '查看番剧详情' : '在 Bangumi 搜索番剧';
    link.href = direct ? `https://bgm.tv/subject/${id}` :
        `https://bgm.tv/subject_search/${encodeURIComponent(animeLabel(song))}?cat=2`;
    link.title = text;
    link.setAttribute('aria-label', text);
    link.textContent = text;
}

async function fetchAnimeDetail(animeName) {
    const cached = animeDetailCache.get(animeName);
    if (cached) return cached;

    const result = { image: '', bangumiId: null, titleRomaji: '' };
    const normalize = name => String(name || '').trim().normalize('NFKC').toLowerCase();
    const names = [animeName, ANIME_ALT_NAMES[animeName]].filter(Boolean).map(normalize);
    function useResults(list, query) {
        const exact = list.find(item => item.type === 2 && [item.name_cn, item.name].some(name => names.includes(normalize(name))));
        if (exact) result.bangumiId = exact.id;
        const cover = exact || pickBestBGMResult(list, query);
        if (!result.image && cover?.images?.large) result.image = cover.images.large;
    }
    useResults(await searchBangumi(animeName), animeName);
    const media = await searchAniList(animeName);
    if (media?.coverImage?.large) result.image = media.coverImage.large;
    if (media?.title?.romaji) result.titleRomaji = media.title.romaji;

    for (const alias of new Set([ANIME_ALT_NAMES[animeName], result.titleRomaji])) {
        if (!result.bangumiId && alias && alias !== animeName) useResults(await searchBangumi(alias), alias);
    }
    if (result.image || result.bangumiId || result.titleRomaji) animeDetailCache.set(animeName, result);
    return result;
}

let detailReturnFocus = null;
let detailRequestId = 0;
function showAnimeDetail(song, { auto = false } = {}) {
    const requestId = ++detailRequestId;
    const modal = $('animeDetailModal');
    const coverWrap = document.querySelector('.detail-cover-wrap');
    const cover = $('detailCover');
    const title = $('detailTitle');
    const romaji = $('detailRomaji');
    const meta = $('detailMeta');
    const songInfo = $('detailSongInfo');
    const bangumiLink = $('bangumiLink');

    const songName = song.titleCN || song.title;

    title.textContent = animeLabel(song);
    romaji.textContent = '';
    meta.innerHTML = `<span><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:2px;"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>${escapeHTML(String(song.type || ''))}</span>`;
    songInfo.innerHTML = `
        <div class="detail-song-icon"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>
        <div class="detail-song-text">
            <div class="detail-song-name">${escapeHTML(songName)}</div>
            <div class="detail-song-artist">${escapeHTML(song.artist)}</div>
        </div>
    `;

    // Reset cover state - show placeholder
    const localCover = staticAnimeCover(song);
    cover.src = localCover || '';
    cover.style.display = localCover ? 'block' : 'none';
    let placeholder = coverWrap.querySelector('.detail-cover-placeholder');
    if (!placeholder) {
        placeholder = document.createElement('div');
        placeholder.className = 'detail-cover-placeholder';
        placeholder.innerHTML = '<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="2" y1="7" x2="7" y2="7"/><line x1="2" y1="17" x2="7" y2="17"/><line x1="17" y1="7" x2="22" y2="7"/><line x1="17" y1="17" x2="22" y2="17"/></svg>';
        coverWrap.appendChild(placeholder);
    }
    placeholder.style.display = localCover ? 'none' : 'flex';

    setBangumiDetailLink(bangumiLink, song);

    if (!modal.classList.contains('show')) detailReturnFocus = auto ? null : document.activeElement;
    modal.classList.add('show');
    if (!auto) modal.querySelector('.detail-close')?.focus();

    if (song.origin !== 'personal' && (!auto || !localCover)) fetchAnimeDetail(animeLabel(song)).then(detail => {
        if (!detail || requestId !== detailRequestId || !modal.classList.contains('show')) return;
        const detailCover = localCover || detail.image;
        if (detailCover) {
            cover.src = detailCover;
            cover.style.display = 'block';
            cover.onerror = () => {
                cover.style.display = 'none';
                placeholder.style.display = 'flex';
            };
            placeholder.style.display = 'none';
            // Also update the full player cover
            const fpCover = $('fpCover');
            const fpFallback = $('fpIconBox')?.querySelector('.fp-cover-fallback');
            if (fpCover && $('fullPlayer')?.style.display !== 'none') {
                fpCover.src = detailCover;
                fpCover.style.display = '';
                if (fpFallback) fpFallback.style.display = 'none';
            }
        }
        if (detail.titleRomaji) romaji.textContent = detail.titleRomaji;
        if (detail.bangumiId) setBangumiDetailLink(bangumiLink, song, detail.bangumiId);
    });

    if (!auto) searchAndLoadFullSong(song);
}

// =====================================================================
// Sakura Particle System
// =====================================================================
function initSakura() {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = document.getElementById('sakuraCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    let petals = [];
    let stars = [];
    const PETAL_COUNT = window.innerWidth < 600 ? 22 : Math.min(52, Math.max(36, Math.round(window.innerWidth * window.innerHeight / 26000)));
    const STAR_COUNT = 8;

    let resizeTimer = 0;
    function resize() {
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
    }
    resize();
    window.addEventListener('resize', () => {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(resize, 200);
    });

    class Petal {
        constructor() { this.reset(true); }
        reset(init) {
            this.x = Math.random() * canvas.width;
            this.y = init ? Math.random() * canvas.height : -20;
            this.foreground = Math.random() < 0.28;
            this.size = this.foreground ? 22 + Math.random() * 10 : 11 + Math.random() * 10;
            this.speedY = (this.foreground ? 1.1 : 0.65) + Math.random() * 0.7;
            this.speedX = -0.3 + Math.random() * 0.6;
            this.rotation = Math.random() * Math.PI * 2;
            this.rotSpeed = (Math.random() - 0.5) * 0.03;
            this.opacity = this.foreground ? 0.72 : 0.48 + Math.random() * 0.22;
            this.wobble = Math.random() * Math.PI * 2;
            this.wobbleSpeed = 0.02 + Math.random() * 0.03;
            const shades = ['219,112,151', '230,139,170', '243,172,194', '207,103,143'];
            this.color = `rgba(${shades[Math.floor(Math.random() * shades.length)]},${this.opacity})`;
        }
        update() {
            this.y += this.speedY;
            this.wobble += this.wobbleSpeed;
            this.x += this.speedX + Math.sin(this.wobble) * 0.3;
            this.rotation += this.rotSpeed;
            if (this.y > canvas.height + 20) this.reset(false);
        }
        draw() {
            ctx.save();
            ctx.translate(this.x, this.y);
            ctx.rotate(this.rotation);
            ctx.fillStyle = this.color;
            ctx.beginPath();
            // A notched blossom petal, visible against both paper and cover art.
            ctx.moveTo(0, -this.size * 0.28);
            ctx.bezierCurveTo(-this.size * 0.42, -this.size * 0.72, -this.size * 0.68, this.size * 0.12, 0, this.size * 0.65);
            ctx.bezierCurveTo(this.size * 0.68, this.size * 0.12, this.size * 0.42, -this.size * 0.72, 0, -this.size * 0.28);
            ctx.closePath();
            ctx.fill();
            ctx.strokeStyle = `rgba(171,73,115,${this.opacity * 0.25})`;
            ctx.lineWidth = 0.65;
            ctx.stroke();
            ctx.restore();
        }
    }

    class Star {
        constructor() {
            this.x = Math.random() * canvas.width;
            this.y = Math.random() * canvas.height;
            this.size = 1 + Math.random() * 2;
            this.twinkleSpeed = 0.02 + Math.random() * 0.04;
            this.twinkle = Math.random() * Math.PI * 2;
            this.baseOpacity = 0.3 + Math.random() * 0.5;
        }
        update() {
            this.twinkle += this.twinkleSpeed;
        }
        draw() {
            const opacity = this.baseOpacity + Math.sin(this.twinkle) * 0.3;
            ctx.save();
            ctx.globalAlpha = Math.max(0, opacity);
            ctx.fillStyle = '#fff';
            ctx.shadowColor = 'rgba(236, 72, 153, 0.5)';
            const isMobile = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
            ctx.shadowBlur = isMobile ? 0 : this.size * 2;
            ctx.beginPath();
            ctx.arc(this.x, this.y, this.size, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
    }

    for (let i = 0; i < PETAL_COUNT; i++) petals.push(new Petal());
    for (let i = 0; i < STAR_COUNT; i++) stars.push(new Star());

    let lastFrame = 0;
    let pageVisible = true;
    let sakuraRafId = null;
    document.addEventListener('visibilitychange', () => { pageVisible = !document.hidden; });
    function animate(ts) {
        // Pause canvas drawing when page is hidden (tab switch / screen lock)
        if (!pageVisible) { sakuraRafId = requestAnimationFrame(animate); return; }
        // Cap at ~24fps to reduce CPU/GPU load on mobile
        if (ts - lastFrame < 42) { sakuraRafId = requestAnimationFrame(animate); return; }
        lastFrame = ts;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        stars.forEach(s => { s.update(); s.draw(); });
        petals.forEach(p => { p.update(); p.draw(); });
        sakuraRafId = requestAnimationFrame(animate);
    }
    sakuraRafId = requestAnimationFrame(animate);
}

// =====================================================================
// Audio Context & Sound Effects
// =====================================================================
let audioContext;
function beep(frequency, duration, type = 'sine') {
    if (!audioContext) audioContext = new AudioContext();
    const osc = audioContext.createOscillator();
    const gain = audioContext.createGain();
    osc.type = type;
    osc.frequency.value = frequency;
    gain.gain.value = 0.06;
    gain.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + duration);
    osc.connect(gain).connect(audioContext.destination);
    osc.start();
    osc.stop(audioContext.currentTime + duration);
}

// =====================================================================
// Notification
// =====================================================================
let notifyTimer = null;
function notify(text) {
    const n = $('notif');
    if (notifyTimer) clearTimeout(notifyTimer);
    n.textContent = text;
    n.classList.add('show');
    notifyTimer = setTimeout(() => { n.classList.remove('show'); notifyTimer = null; }, NOTIFY_DURATION);
}

// =====================================================================
// PK retries are for transient failures only.
// =====================================================================
function pkDenied(error) {
    return /permission[_ -]denied/i.test(error?.code || error?.message || '');
}

function reportPKError(action, error) {
    console.warn('[PK]', action, error);
    if (pkDenied(error)) {
        notify(action === '加入房间' ? '房间已满、已过期或无权加入，请向房主确认房间号' :
            action + '被拒绝，请联系站长检查联机数据库权限');
    } else {
        notify(action + '失败，请检查网络后重试');
    }
}

async function retryPK(fn, label) {
    for (let i = 0; i < PK_RETRY_COUNT; i++) {
        try {
            return await fn();
        } catch (e) {
            if (pkDenied(e) || i + 1 === PK_RETRY_COUNT || !/network|disconnect|unavailable|timeout/i.test(e.code || e.message)) throw e;
            console.warn(`[PK] ${label} attempt ${i + 1}:`, e);
            await new Promise(r => setTimeout(r, PK_RETRY_DELAY));
        }
    }
}

// =====================================================================
// Sparkle Effects
// =====================================================================
function spawnSparkles(element, count = 4) {
    const rect = element.getBoundingClientRect();
    const container = element.closest('.content') || element.parentElement;
    if (!container) return;
    const containerRect = container.getBoundingClientRect();
    const symbols = ['✦', '✧', '⋆', '✿'];
    for (let i = 0; i < count; i++) {
        const spark = document.createElement('span');
        spark.className = 'sparkle-burst';
        spark.textContent = symbols[i % symbols.length];
        const offsetX = (Math.random() - 0.5) * 60;
        const offsetY = (Math.random() - 0.5) * 40;
        spark.style.left = (rect.left - containerRect.left + rect.width / 2 + offsetX) + 'px';
        spark.style.top = (rect.top - containerRect.top + rect.height / 2 + offsetY) + 'px';
        spark.style.setProperty('--sx', (Math.random() - 0.5) * 60 + 'px');
        spark.style.setProperty('--sy', -20 - Math.random() * 40 + 'px');
        spark.style.color = Math.random() > 0.5 ? '#E88D7D' : '#D4A574';
        container.appendChild(spark);
        setTimeout(() => spark.remove(), 800);
    }
}

// =====================================================================
// Celebration Effect
// =====================================================================
function spawnCelebration() {
    const emojis = ['🎉', '✨', '🌟', '🎵', '🎶', '🌸', '💫', '⭐', '🎀', '💖'];
    for (let i = 0; i < 15; i++) {
        setTimeout(() => {
            const el = document.createElement('div');
            el.className = 'celebration-emoji';
            el.textContent = emojis[Math.floor(Math.random() * emojis.length)];
            el.style.left = Math.random() * 100 + 'vw';
            el.style.top = -30 + 'px';
            el.style.animationDuration = (2 + Math.random() * 2) + 's';
            document.body.appendChild(el);
            setTimeout(() => el.remove(), 4000);
        }, i * 120);
    }
}

// =====================================================================
// Ripple Effect
// =====================================================================
function createRipple(e) {
    const el = e.target.closest('.btn, .opt-btn, .play-btn, .settings-chip');
    if (!el || el.disabled) return;
    const rect = el.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height);
    const span = document.createElement('span');
    span.className = 'ripple-effect';
    span.style.width = size + 'px';
    span.style.height = size + 'px';
    span.style.left = (e.clientX - rect.left - size/2) + 'px';
    span.style.top = (e.clientY - rect.top - size/2) + 'px';
    el.appendChild(span);
    setTimeout(() => span.remove(), 600);
}

// =====================================================================
// Screen Flash Feedback
// =====================================================================
function flashScreen(color) {
    const overlay = document.getElementById('flashOverlay');
    if (!overlay) return;
    overlay.style.transition = 'none';
    overlay.style.background = color;
    overlay.style.opacity = '0.15';
    overlay.offsetHeight; // Force reflow
    overlay.style.transition = 'opacity 0.4s ease-out';
    overlay.style.opacity = '0';
}

function animateScore(element, newValue) {
    if (!element) return;
    const oldValue = parseInt(element.textContent) || 0;
    if (oldValue === newValue) return;

    const newStr = String(newValue);
    element.innerHTML = '';

    for (let i = 0; i < newStr.length; i++) {
        const span = document.createElement('span');
        span.className = 'score-digit';
        span.textContent = newStr[i];
        span.style.animationDelay = (i * 0.05) + 's';
        element.appendChild(span);
    }

    setTimeout(() => {
        element.textContent = newValue;
    }, 450);
}

// =====================================================================
// View Navigation
// =====================================================================
function showView(viewName) {
    gameState.plans = viewName === 'game' ? new Map() : null;
    gameState.returningToQuestion = false;
    gameState.upcomingStarted = false;
    gameState.deferred = new Set();
    gameState.audioPrefetch?.cancel(true);
    if (viewName !== 'game' && $('animeDetailModal').classList.contains('show')) closeDetailModal();
    if (viewName !== 'library' && libraryPreviewSession.activeKey) stopLibraryPreview();
    if (viewName !== 'game') {
        gameState.fetchGeneration++;
        gameState.mediaState = 'idle';
        if (audio.getAttribute('src')) {
            audio.pause();
            audio.removeAttribute('src');
            audio.load();
        }
        stopQuestionLoad();
        clearQuizMediaTimeout();
    }
    if (viewName !== 'library') stopLibraryPreview();
    if (!['game', 'recap'].includes(viewName) || gameState.mode !== 'pk') {
        if (roomId && gameState.mode === 'pk' && (gameState.pkReady || gameState.pkVoting)) {
            update(ref(db, 'rooms/' + roomId), { [`rematch/${user.uid}`]: null })
                .catch(error => console.warn('[PK] 取消再战失败', error));
        }
        roomUnsub?.();
        roomUnsub = null;
        if (viewName !== 'room') roomId = null;
    }
    stopFullPlayer();
    stopQuizYT();
    if (ytPlayer && ytPlayer.stopVideo) ytPlayer.stopVideo();
    audio.pause();
    gameState.isPlaying = false;
    $('visualizer')?.classList.add('hidden');
    $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
    // Clean up celebration emojis
    document.querySelectorAll('.celebration-emoji').forEach(el => el.remove());
    document.querySelectorAll('.content > div').forEach(d => d.classList.add('hidden'));
    const target = $('v-' + viewName);
    if (target) target.classList.remove('hidden');
    if (viewName === 'leaderboard') renderLeaderboard();
    if (viewName === 'library') renderLibrary();
    if (viewName === 'lobby') {
        gameState.mode = 'single';
        setupPKPools();
        connectFirebase();
    }
    if (viewName === 'menu') {
        const pool = getFilteredSongs();
        updateHomeHero(uniqueChallengePool(pool), true);
        warmHomeDraw(pool);
    }
}

// =====================================================================
// Single Player Mode
// =====================================================================
function startMode(mode, sourceSongs = null, poolName = '') {
    gameState.mode = 'single';
    gameState.gameMode = mode || 'anime';
    const modeLabelEl = $('modeLabel');
    if (modeLabelEl) {
        modeLabelEl.textContent = poolName ||
            (({ anime: '猜番剧', song: '猜歌名', artist: '猜歌手', mixed: '混合' })[gameState.gameMode] || '猜番剧');
        modeLabelEl.style.display = '';
    }
    gameState.score = 0;
    gameState.questionIndex = 0;
    gameState.combo = 0;
    gameState.maxCombo = 0;
    gameState.correctCount = 0;
    gameState.answerHistory = [];
    gameState.skipped = new Map();
    gameState.finished = false;
    gameState.failedQuestionSongs = [];
    gameState.recentQuestions = [];
    gameState.viewingHistory = false;
    const available = sourceSongs || getFilteredSongs();
    const pool = mode === 'artist' ? available.filter(song => song.origin !== 'personal' || song.artist?.trim()) : available;
    if (available.length && !pool.length) {
        notify('这些歌曲还没有歌手资料，请先在个人曲库补充。');
        return;
    }
    if (pool.length === 0) {
        notify(filterState.watchedOnly ? '追番曲库为空，请先在「我的曲库」标记追番' : '曲库为空，请调整筛选条件');
        return;
    }
    const draft = gameState.homeDraw;
    gameState.homeDraw = null;
    const reuse = draft && draft.count === gameState.questionCount && draft.pool.length === pool.length &&
        pool.every((song, i) => draft.pool[i] === song);
    gameState.activePool = reuse ? draft.pool : pool;
    const keyForTitle = animeAnswerKeyFor(gameState.activePool);
    const enoughOptions = reuse ? draft.enoughOptions :
        new Set(pool.map(song => keyForTitle(animeLabel(song)))).size >= 4 &&
        new Set(pool.map(s => s.artist).filter(Boolean)).size >= 4;
    const seasonDistractors = !sourceSongs && filterState.source?.startsWith('season:')
        ? (QUARTER_CATALOG[filterState.source.slice(7)] || []).filter(song => !filterState.types.size || filterState.types.has(song.type))
        : null;
    gameState.optionPool = enoughOptions ? gameState.activePool : (seasonDistractors || getAllSongs());
    gameState.playlist = reuse ? draft.songs : buildPlaylist(pool, gameState.questionCount);
    $('singleHeader').classList.remove('hidden');
    $('pkHeader').classList.add('hidden');
    $('comboArea').innerHTML = '';
    $('songInfo').classList.remove('show');
    $('totalQ').textContent = gameState.playlist.length;
    showView('game');
    if (reuse && draft.options && gameState.gameMode === 'anime')
        gameState.plans.set(draft.songs[0], { type: 'anime', options: draft.options });
    loadQuestion();
}

// =====================================================================
// PK Mode
// =====================================================================
let pkLibrary, pkPersonal, pkInitial, pkRound;
let pkSaving = false;
let pkEditing = false;
let pkRoomSession = 0;

function setupPKPools() {
    pkLibrary ??= createPKLibrary(PK_SONGS, QUARTER_CATALOG, PRESET_POOLS);
    const source = filterState.source;
    const personal = filterState.watchedOnly || filterState.types.size > 0 || source === 'mix' || source === 'custom' || source === 'ranked';
    pkPersonal = personal ? pkLibrary.current(getFilteredSongs().filter(song => song.origin !== 'personal')) : null;
    const preferred = pkPersonal || pkLibrary.pools.get(source) || pkLibrary.pools.get('all');
    pkInitial = preferred.songs.length >= PK_COUNT ? preferred : pkLibrary.pools.get('all');
    $('pkLobbyPool').textContent = (preferred !== pkInitial ? '当前曲库可联机歌曲不足 10 首，改用' : '') +
        pkInitial.label + ' · ' + PK_COUNT + ' 题 · 建房后可更换';
}

function pkPoolButton(pool, shortLabel) {
    const count = pool.songs.length;
    return `<button type="button" data-pk-pool="${pool.id}" aria-pressed="false" ${count < PK_COUNT ? 'disabled' : ''}>
        <span>${shortLabel || pool.label}</span><small>${count} 首</small></button>`;
}

function renderPKMonths(year) {
    const pool = id => pkLibrary.pools.get(id);
    $('pkMonths').innerHTML = pkPoolButton(pool('year:' + year), '全年') +
        ['01', '04', '07', '10'].map(month => {
            const quarter = pool('season:' + year + '-' + month);
            return quarter ? pkPoolButton(quarter, Number(month) + ' 月') : '';
        }).join('');
    markPKPool();
}

function markPKPool() {
    $('pkPoolEditor').querySelectorAll('[data-pk-pool]').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.pkPool === pkRound?.id));
    });
}

function renderPKPresets() {
    const choices = [...LIBRARY_PRESETS.map(item => 'preset:' + item.id), 'all', 'legacy'];
    $('pkPoolPresets').innerHTML = choices.map(id => pkPoolButton(pkLibrary.pools.get(id))).join('') +
        (pkPersonal ? pkPoolButton(pkPersonal, '房主自选') : '');
    markPKPool();
}

function showPKPoolNote() {
    $('pkPoolNote').textContent = pkEditing
        ? '可叠加多个目录和季度。仅匹配公共曲库，去重后满 10 首可用。切回快速选择可保留原设置。'
        : '开局前点选即可更换，灰色曲库不足 10 首。' + (pkPersonal?.excluded ? '自选中有 ' + pkPersonal.excluded + ' 首仅本地可用，已排除。' : '');
}

function renderPKRoom(data) {
    const host = data.host === user.uid;
    const first = !pkRound;
    pkRound = pkLibrary.resolve(data);
    if (!pkRound) {
        notify('无法识别房间题库，请双方刷新网页后重新建房');
        showView('lobby');
        return;
    }
    const summary = pkRound.label + ' · ' + pkRound.count + ' 首 · ' + PK_COUNT + ' 题';
    $('pkPoolSummary').textContent = summary;
    $('pkPoolEditor').classList.toggle('hidden', !host);
    if (!host) $('pkPoolNote').textContent = '由房主选择曲库，双方题目和选项顺序相同。';
    if (host && first) {
        renderPKPresets();
        const session = pkRoomSession;
        setupPKMixer({
            library: pkLibrary, years: pickerYears, songs: builtinSongs,
            watched: filterWatchedSongs(builtinSongs, getWatchedAnimeKeys(), true),
            imported: getCustomSongs(),
            isActive: () => session === pkRoomSession && !!roomId && gameState.mode !== 'pk',
            apply: draft => selectPKPool(draft.id, draft),
            onEdit(open) {
                pkEditing = open;
                $('btnStartPk').disabled = open || pkSaving || !$('p2Card').classList.contains('active');
                showPKPoolNote();
            }
        });
        $('pkYear').innerHTML = pickerYears.map(year => `<option value="${year}">${year} 年</option>`).join('');
        $('pkYear').value = /^(?:year|season):(\d{4})/.exec(pkRound.id)?.[1] || pickerYears[0];
        renderPKMonths($('pkYear').value);
    }
    if (host) markPKPool();
    $('btnStartPk').disabled = !host || !data.guest || pkSaving || pkEditing;
}

async function selectPKPool(id, draft = null) {
    if (pkSaving || !roomId || !pkRound || (!draft && id === pkRound.id) || $('pkPoolEditor').classList.contains('hidden')) return;
    // Different combinations can share the same count-based current:N id.
    const pool = draft || (id === pkPersonal?.id ? pkPersonal : pkLibrary.pools.get(id));
    const selection = pkLibrary.draw(pool, buildPlaylist);
    if (!selection) { notify('该曲库不足 10 首，请选择其他范围'); return; }
    const rid = roomId;
    pkSaving = true;
    $('pkPoolEditor').disabled = true;
    $('btnStartPk').disabled = true;
    $('roomMsg').textContent = '正在同步曲库…';
    try {
        const result = await runTransaction(ref(db, 'rooms/' + rid),
            room => changeWaitingPool(room, user.uid, selection), { applyLocally: false });
        if (!result.committed || roomId !== rid) {
            if (roomId === rid) notify('房间状态已改变，未切换曲库');
            return false;
        }
        if (draft) {
            pkPersonal = draft;
            renderPKPresets();
            notify('已将组合应用到当前房间');
        }
        return true;
    } catch (error) {
        if (roomId === rid) reportPKError('更换曲库', error);
    } finally {
        if (roomId === rid) {
            pkSaving = false;
            $('pkPoolEditor').disabled = false;
            $('btnStartPk').disabled = pkEditing || !$('p2Card').classList.contains('active');
            $('roomMsg').textContent = '';
        }
    }
}

$('pkYear').addEventListener('change', event => renderPKMonths(event.target.value));
$('pkPoolEditor').addEventListener('click', event => {
    const button = event.target.closest('[data-pk-pool]');
    if (button && !button.disabled) selectPKPool(button.dataset.pkPool);
});

let pkBusy = false;
async function withLobby(action, task) {
    if (pkBusy) return;
    if (!navigator.onLine) { notify('当前没有网络连接，请联网后重试'); return; }
    const lobby = $('v-lobby');
    const buttons = lobby.querySelectorAll('[data-action^="pk"]');
    pkBusy = true;
    buttons.forEach(button => { button.disabled = true; });
    try {
        if (!user && !await connectFirebase()) { notify('联机登录失败，请检查网络后重试'); return; }
        if (!lobby.classList.contains('hidden')) await task();
    } catch (error) {
        reportPKError(action, error);
    } finally {
        pkBusy = false;
        buttons.forEach(button => { button.disabled = false; });
    }
}

async function pkCreate() {
    return withLobby('创建房间', async () => {
        const selection = pkLibrary.draw(pkInitial, buildPlaylist);
        if (!selection) { notify('当前曲库不足 10 首，请更换曲库'); return; }
        let created = false;
        for (let attempt = 0; attempt < 10 && !created; attempt++) {
            const rid = String(Math.floor(1000 + Math.random() * 9000));
            const result = await retryPK(() => runTransaction(ref(db, 'rooms/' + rid), current => {
                if (current !== null) return;
                return {
                    host: user.uid,
                    guest: null,
                    status: 'waiting',
                    timestamp: serverTimestamp(),
                    scores: { [user.uid]: 0 },
                    ...selection,
                };
            }, { applyLocally: false }), 'pkCreate').catch(error => {
                // A full room is private. Try a different number once on a denied collision.
                if (attempt === 0 && pkDenied(error)) return { committed: false };
                throw error;
            });
            if (result.committed) {
                enterRoom(rid);
                created = true;
            }
        }
        if (!created) notify('房间号暂时不足，请再试一次');
    });
}

async function pkJoin() {
    const rid = $('roomIdInput').value.trim();
    if (!/^[1-9]\d{3}$/.test(rid)) { notify('请输入有效的4位数字房间号'); return; }
    return withLobby('加入房间', async () => {
        const snap = await retryPK(() => get(ref(db, 'rooms/' + rid)), 'pkJoin.getDoc');
        if (!snap.exists()) { notify('房间号不存在或已过期'); return; }
        const d = snap.val();
        if (d.host === user.uid) { notify('你是房主，请让好友在另一台设备上加入'); return; }
        if (d.status !== 'waiting' || (d.guest && d.guest !== user.uid)) { notify('房间已满或已开局'); return; }
        if (!pkLibrary.resolve(d)) { notify('无法识别房间题库，请双方刷新网页'); return; }
        if (!d.guest) {
            const result = await retryPK(() => runTransaction(ref(db, 'rooms/' + rid), current => {
                // get() does not guarantee a populated transaction cache on the first call.
                current ??= d;
                if (current.status !== 'waiting' || current.host !== d.host || current.guest) return;
                return {
                    ...current,
                    guest: user.uid,
                    scores: { ...current.scores, [user.uid]: 0 }
                };
            }, { applyLocally: false }), 'pkJoin.transaction');
            if (!result.committed) {
                notify('喵呜~ 这个房间已经满了...试试其他房间吧');
                return;
            }
        }
        enterRoom(rid);
    });
}

function pkShare() {
    if (!roomId) return;
    const url = new URL(location.href);
    url.searchParams.set('room', roomId);
    if (navigator.share) {
        navigator.share({ title: '萌豚挑战', text: `房间号：${roomId}`, url: url.toString() });
    } else {
        navigator.clipboard.writeText(url.toString()).then(() => {
            $('shareFeedback').textContent = '链接已复制！';
            setTimeout(() => $('shareFeedback').textContent = '', 2000);
        });
    }
}

async function pkStart() {
    if (!roomId || !user || pkSaving || pkEditing) return;
    try {
        const result = await runTransaction(ref(db, 'rooms/' + roomId), current => {
            if (!current || current.host !== user.uid || !current.guest || current.status !== 'waiting') return;
            return { ...current, status: 'playing' };
        }, { applyLocally: false });
        if (!result.committed) notify('房间状态已变化，请刷新后重试');
    } catch (e) {
        reportPKError('开始对战', e);
    }
}

function renderRematchButton() {
    const button = $('restartBtn');
    const pk = gameState.mode === 'pk';
    button.disabled = pk && (gameState.pkVoting || gameState.pkStarting);
    $('restartText').textContent = !pk ? '再来一局' :
        gameState.pkStarting ? '正在开始下一局…' :
        gameState.pkVoting ? '正在同步…' :
        gameState.pkReady ? '已准备 · 点击取消' :
        gameState.opponentReady ? '对手已准备 · 再来一局' : '再来一局';
}

async function voteRematch() {
    if (!roomId || !user || !gameState.pkFinished || gameState.pkVoting || gameState.pkStarting) return;
    const rid = roomId, round = gameState.pkRoundNumber;
    const ready = !gameState.pkReady;
    gameState.pkVoting = true;
    renderRematchButton();
    try {
        await runTransaction(ref(db, 'rooms/' + rid + '/rematch/' + user.uid),
            () => ready ? true : null, { applyLocally: false });
    } catch (error) {
        if (roomId === rid && gameState.pkRoundNumber === round) reportPKError('同步再战意愿', error);
    } finally {
        if (roomId === rid && gameState.pkRoundNumber === round) {
            gameState.pkVoting = false;
            renderRematchButton();
        }
    }
}

async function startRematch(rid, round) {
    if (gameState.pkStarting) return;
    const pool = pkLibrary.pools.get(pkRound.id) || pkPersonal;
    const draw = makeRematchDraw(pkLibrary, pool, pkRound, buildPlaylist);
    if (!draw) { notify('无法恢复原曲库，请重新建房'); return; }
    gameState.pkStarting = true;
    renderRematchButton();
    try {
        await runTransaction(ref(db, 'rooms/' + rid),
            room => restartPKRoom(room, user.uid, round, draw), { applyLocally: false });
    } catch (error) {
        if (roomId === rid && gameState.pkRoundNumber === round) reportPKError('开始下一局', error);
    } finally {
        if (roomId === rid && gameState.pkRoundNumber === round) {
            gameState.pkStarting = false;
            renderRematchButton();
        }
    }
}

function enterRoom(rid) {
    if ($('v-lobby').classList.contains('hidden')) return;
    roomId = rid;
    pkRoomSession++;
    pkRankSettings = null;
    pkEditing = false;
    pkRound = null;
    pkSaving = false;
    showView('room');
    $('roomMsg').textContent = '';
    $('pkPoolSummary').textContent = '正在同步…';
    $('pkPoolNote').textContent = '';
    $('pkPoolEditor').disabled = false;
    $('pkPoolEditor').classList.add('hidden');
    $('roomIdDisplay').textContent = rid;
    const p2 = $('p2Card');
    const btn = $('btnStartPk');
    p2.classList.remove('active');
    p2.classList.add('waiting');
    p2.querySelector('.player-avatar').textContent = '?';
    p2.querySelector('.player-name').textContent = '等待加入...';
    btn.disabled = true;
    btn.className = 'btn btn-secondary';
    btn.textContent = '等待对手加入...';
    const roomRef = ref(db, 'rooms/' + rid);
    roomUnsub = onValue(roomRef, snap => {
        if (rid !== roomId || !snap.exists()) return;
        const d = snap.val();
        if (d.status === 'waiting') renderPKRoom(d);
        if (d.guest && d.status === 'waiting') {
            p2.classList.remove('waiting');
            p2.classList.add('active');
            p2.querySelector('.player-avatar').textContent = 'P2';
            p2.querySelector('.player-name').textContent = '对手已加入';
            if (d.host === user.uid) {
                btn.className = 'btn btn-primary';
                btn.textContent = '⚔️ 开始对战';
                btn.setAttribute('data-action', 'pkStart');
            } else {
                btn.textContent = '等待房主开始喵~';
            }
        }
        const roundNumber = d.round ?? 1;
        if (d.status === 'playing' && (gameState.mode !== 'pk' || roundNumber > gameState.pkRoundNumber)) {
            const round = pkLibrary.resolve(d);
            if (!round) {
                notify('房间题库已更新，请重新创建房间');
                showView('lobby');
                return;
            }
            gameState.mode = 'pk';
            gameState.gameMode = 'anime';
            gameState.pkRoundNumber = roundNumber;
            gameState.pkStarting = false;
            gameState.pkVoting = false;
            gameState.pkReady = false;
            gameState.opponentReady = false;
            gameState.pkCelebrated = false;
            gameState.pkFinished = false;
            gameState.opponentFinished = false;
            gameState.pkReview = { opponent: d.host === user.uid ? d.guest : d.host, submitted: false, status: 'idle', rows: null };
            $('recapList').replaceChildren();
            $('endModal').classList.remove('show');
            $('comboArea').innerHTML = '';
            $('myScoreText').textContent = '0';
            $('opScoreText').textContent = '0';
            gameState.score = 0;
            gameState.opponentScore = 0;
            gameState.questionIndex = 0;
            gameState.combo = 0;
            gameState.maxCombo = 0;
            gameState.correctCount = 0;
            gameState.answerHistory = [];
            gameState.skipped = new Map();
            gameState.finished = false;
            gameState.viewingHistory = false;
            gameState.playlist = round.playlist;
            gameState.optionPool = round.options;
            pkRound = round;
            gameState.pkChoices = buildPKChoices(round, rid);
            $('singleHeader').classList.add('hidden');
            $('pkHeader').classList.remove('hidden');
            $('songInfo').classList.remove('show');
            $('totalQ').textContent = gameState.playlist.length;
            showView('game');
            window.scrollTo(0, 0);
            loadQuestion();
        }
        if (d.status === 'playing' && roundNumber === gameState.pkRoundNumber) {
            const opId = d.host === user.uid ? d.guest : d.host;
            gameState.opponentScore = d.scores?.[opId] || 0;
            gameState.opponentFinished = !!d.finished?.[opId];
            gameState.pkReady = !!d.rematch?.[user.uid];
            gameState.opponentReady = !!d.rematch?.[opId];
            $('opScoreText').textContent = gameState.opponentScore;
            if (gameState.pkFinished) {
                renderPKResult();
                renderRematchButton();
                if (!$('v-recap').classList.contains('hidden')) refreshPKReview();
                if (canRematch(d, user.uid, roundNumber)) startRematch(rid, roundNumber);
            }
        }
    }, error => {
        if (rid !== roomId) return;
        showView('lobby');
        reportPKError('同步房间', error);
    });
}

function checkInvite() {
    try {
        const rid = new URL(location.href).searchParams.get('room');
        if (rid && /^\d{4}$/.test(rid)) {
            showView('lobby');
            $('roomIdInput').value = rid;
        }
    } catch (e) {
        console.error('[PK] checkInvite:', e);
    }
}

// =====================================================================
// Game Core
// =====================================================================
// No network activity on the menu. Discard the draft if the pool or the
// question count has changed by the time the player presses Start.
let draftTimer;
function warmHomeDraw(pool) {
    clearTimeout(draftTimer);
    gameState.homeDraw = null;
    draftTimer = setTimeout(() => {
        if ($('v-menu').classList.contains('hidden') || !pool.length) return;
        const count = gameState.questionCount;
        const titleKey = animeAnswerKeyFor(pool);
        const enoughOptions = new Set(pool.map(s => titleKey(animeLabel(s)))).size >= 4 &&
            new Set(pool.map(s => s.artist).filter(Boolean)).size >= 4;
        const songs = buildPlaylist(pool, count);
        const options = enoughOptions ? shuffle([...scoreOptions(songs[0], 'anime', pool), animeLabel(songs[0])]) : null;
        gameState.homeDraw = { pool, count, songs, options, enoughOptions };
    }, 180);
}

function usablePrepared(song, result) {
    return !!result?.url && !isRejectedAudio(song, result) &&
        !(result.source === 'youtube' && Date.now() < (gameState.youtubeUnavailableUntil || 0));
}

function primeNextPlayer() {
    const { playlist, questionIndex, audioPrefetch, viewingHistory, finished } = gameState;
    const next = playlist[preparedIndex(gameState, questionIndex + 1, usablePrepared)];
    const result = !viewingHistory && !finished && next && audioPrefetch.peek(next);
    if (!gameState.upcomingStarted || !usablePrepared(next, result)) return quizBuffer.clear();
    quizBuffer.prime(next, result, navigator.connection);
    if (!ytReady && !youtubeApiPromise && playlist.slice(questionIndex + 1, questionIndex + 4)
        .some(song => audioPrefetch.peek(song)?.source === 'youtube')) {
        ensureYouTubeAPI().catch(() => {});
    }
}

// Only warm the player API, never start a second embed or select a video here.
function warmEmbeddedPlayer(song) {
    if (ytReady || youtubeApiPromise || navigator.connection?.saveData ||
        audioSourcePref === 'bilibili-only' || song.origin === 'personal' ||
        !song.youtubeVideoId || song.itunesPreviewUrl || Date.now() < (gameState.youtubeUnavailableUntil || 0)) return;
    ensureYouTubeAPI().catch(() => {});
}

function prepareUpcoming() {
    const { playlist, questionIndex, audioPrefetch, viewingHistory, finished, mode, plans } = gameState;
    if (!plans || !audioPrefetch || viewingHistory || finished) return;
    const { depth, concurrency } = preparationBudget(navigator.connection, matchMedia('(pointer:coarse)').matches);
    const upcoming = playlist.slice(questionIndex + 1, questionIndex + 1 + depth);
    audioPrefetch.plan(upcoming.map(song => [song, song]), concurrency);
    if (upcoming.length) warmEmbeddedPlayer(upcoming[0]);
    primeNextPlayer();
    if (mode !== 'single') return;
    // Split heavy distractor scoring across idle periods. Never write a draft
    // to a new round, or change the options of a question already on screen.
    const queue = playlist.slice(questionIndex + 1, questionIndex + 2 + depth);
    const build = () => {
        if (plans !== gameState.plans || gameState.viewingHistory || gameState.finished) return;
        const song = queue.shift();
        if (song !== gameState.currentSong && !plans.has(song)) questionPlan(song);
        if (queue.length) schedule();
    };
    const schedule = () => window.requestIdleCallback ? window.requestIdleCallback(build, { timeout: 300 }) : setTimeout(build, 24);
    if (queue.length) schedule();
}

function questionPlan(song) {
    const plans = gameState.plans;
    if (plans.has(song)) return plans.get(song);
    let type = gameState.gameMode === 'mixed' ? ['anime', 'song', 'artist'][Math.floor(Math.random() * 3)] : gameState.gameMode;
    if (type === 'artist' && song.origin === 'personal' && !song.artist) type = 'anime';
    const options = shuffle([...buildWrongOptions(song, type), getGuessValue(song, type)]);
    const plan = { type, options };
    plans.set(song, plan);
    return plan;
}

function setQuizMediaState(state, message) {
    gameState.mediaState = state;
    if (state === 'playing' && gameState.mode === 'single' && !gameState.viewingHistory && !gameState.isLocked) {
        recordLocalAudioCheck(gameState.currentSong, 'played', gameState.lastAudioResult?.source || '');
        noteSourceSuccess(gameState.currentSong, gameState.lastAudioResult?.source);
    }
    if ((state === 'playing' || state === 'ready' || state === 'awaiting-play') &&
        !gameState.viewingHistory && gameState.audioPrefetch && !gameState.upcomingStarted) {
        gameState.upcomingStarted = true;
        prepareUpcoming();
    }
    const status = $('playerStatus');
    if (status) {
        status.textContent = message || '';
        status.dataset.state = state;
        if (state === 'searching') {
            gameState.audioLoadStartedAt = Date.now();
            delete status.dataset.loadMs;
            delete status.dataset.progressMs;
            status.title = '';
        }
        if ((state === 'ready' || state === 'playing') && !status.dataset.loadMs && gameState.audioLoadStartedAt) {
            status.dataset.loadMs = String(Date.now() - gameState.audioLoadStartedAt);
            status.title = `本题音源就绪耗时 ${(Number(status.dataset.loadMs) / 1000).toFixed(2)} 秒`;
        }
        if (state === 'playing' && !status.dataset.progressMs && gameState.audioLoadStartedAt &&
            !gameState.viewingHistory && !gameState.isLocked) measureQuizProgress(status);
    }
    const canPlay = state === 'awaiting-play' || state === 'ready' || state === 'playing' || (state === 'buffering' && gameState.isPlaying);
    const canAnswer = state === 'ready' || state === 'playing';
    if (canAnswer && gameState.mode === 'single' && !gameState.isLocked && !gameState.viewingHistory && gameState.recentQuestions) {
        recordPresentedQuestion();
    }
    const playButton = $('playBtn');
    if (playButton) playButton.disabled = !canPlay;
    document.querySelectorAll('.opt-btn').forEach(button => { button.disabled = gameState.isLocked || !canAnswer; });
    const retryButton = $('retryAudioBtn');
    if (retryButton) {
        retryButton.hidden = state === 'idle' || state === 'searching';
        retryButton.disabled = state === 'switching';
    }
    const skipButton = $('skipAudioBtn');
    if (skipButton) skipButton.hidden = gameState.mode !== 'single' || gameState.isLocked ||
        !['searching', 'switching', 'buffering', 'awaiting-play'].includes(state);
    if (canAnswer || state === 'awaiting-play') {
        if (gameState.lastAudioResult?.source === 'youtube') quizYT.waiting = false;
        clearQuizMediaTimeout();
        stopQuestionLoad();
    }
}

// A ready/playing event can precede an advancing media clock. Sample only
// until the first positive position, without logging track IDs or sending data.
function measureQuizProgress(status) {
    const generation = gameState.fetchGeneration;
    const start = gameState.audioLoadStartedAt;
    const deadline = Date.now() + 3000;
    const sample = () => {
        if (generation !== gameState.fetchGeneration || gameState.mediaState !== 'playing' ||
            gameState.isLocked || gameState.viewingHistory || status.dataset.progressMs) return;
        const position = quizYT.active ? ytPlayer?.getCurrentTime?.() : audio.currentTime;
        if (position > 0) {
            status.dataset.progressMs = String(Date.now() - start);
            status.title += ' · 到播放进度启动 ' + status.dataset.progressMs + ' 毫秒';
        } else if (Date.now() < deadline) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
}

let quizMediaTimeout = null;

function stopQuestionLoad() {
    const load = gameState.questionLoad;
    if (!load) return;
    gameState.questionLoad = null;
    clearTimeout(load.timer);
    load.controller.abort();
}

function startQuestionLoad() {
    if (gameState.questionLoad) return;
    const controller = new AbortController();
    const timer = gameState.mode === 'single' ? setTimeout(() => skipUnplayableQuestion('音频等待超时'), 15000) : null;
    gameState.questionLoad = { controller, timer };
}

function clearQuizMediaTimeout() {
    if (quizMediaTimeout) clearTimeout(quizMediaTimeout);
    quizMediaTimeout = null;
}

function armQuizMediaTimeout(reason, delay = 12000, youtubeConnection = false) {
    clearQuizMediaTimeout();
    const generation = gameState.fetchGeneration;
    const recording = gameState.lastAudioResult;
    const hasBackup = recording?.alternatives?.some(item => item.source !== recording.source);
    quizMediaTimeout = setTimeout(() => {
        quizMediaTimeout = null;
        if (generation !== gameState.fetchGeneration) return;
        if (youtubeConnection && !hasBackup) {
            gameState.youtubeUnavailableUntil = Date.now() + 60000;
            gameState.youtubeFailureReason = reason;
        }
        recoverQuestionAudio(reason);
    }, hasBackup ? Math.min(5000, delay) : delay);
}

function loadQuestion() {
    if ($('animeDetailModal').classList.contains('show')) closeDetailModal();
    $('gameAudioPanel').classList.remove('answered');
    stopQuizYT();
    clearQuizMediaTimeout();
    stopQuestionLoad();
    audioRetryCount = 0; // fresh retry budget per question
    gameState.mediaRetryCount = 0;
    gameState.recoveringAudio = false;
    gameState.failedAudioSources = new Set();
    gameState.failedBiliVideos = new Set();
    gameState.failedYtVideos = new Set();
    gameState.failedItunesUrls = new Set();
    const gen = ++gameState.fetchGeneration;
    if (gameState.questionIndex >= gameState.playlist.length) {
        audio.pause();
        endGame();
        return;
    }

    // History viewing mode — show past answer with result markers
    if (gameState.viewingHistory) {
        gameState.audioPrefetch?.cancel(true);
        const record = gameState.answerHistory[gameState.questionIndex];
        if (!record) { gameState.viewingHistory = false; return; }
        gameState.correctAnime = record.song.anime;
        gameState.currentSong = record.song;
        gameState.lastAudioResult = null;
        gameState.isLocked = true;
        audio.pause();
        gameState.isPlaying = false;
        $('visualizer').classList.add('hidden');
        $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
        $('playBtn').disabled = true;
        $('playerStatus').textContent = '回顾模式 — 搜索中...';
        progressFill.style.width = '0%';
        $('qNum').textContent = (record.questionIndex ?? gameState.questionIndex) + 1;
        const histCorrect = gameState.answerHistory.slice(0, gameState.questionIndex + 1).filter(r => r.isCorrect).length;
        animateScore($('scoreText'), histCorrect);
        $('songInfo').classList.remove('show');
        $('hintBar')?.classList.add('hidden');
        renderHistoryOptions(record);
        showSongInfo(record.isCorrect);
        // Fetch audio for playback during review
        fetchAudio(record.song.title, record.song.artist, record.song.anime, record.song.type, null, record.song).then(result => {
            if (gen !== gameState.fetchGeneration) return;
            if (!result) {
                $('playerStatus').textContent = '回顾模式 — 无音频';
                return;
            }
            gameState.lastAudioResult = result;
            $('rejectAnswerAudio').disabled = result.source === 'local';
            const url = result.url;
            if (url.startsWith('yt:')) {
                quizYT.active = true;
                quizYT.videoId = url.slice(3);
                $('playerStatus').textContent = '回顾模式 (YouTube源)';
            } else {
                quizYT.active = false;
                quizYT.videoId = null;
                audio.src = url;
                $('playerStatus').textContent = result.source === 'bilibili' ? '回顾模式 (B站源)' : '回顾模式';
            }
            $('playBtn').disabled = false;
        });
        // Review mode: show a button to manually open detail instead of auto-showing
        $('reviewDetailBtn').style.display = '';
        updateNavButtons();
        return;
    }

    if (!gameState.returningToQuestion) prioritizePrepared(gameState, usablePrepared);
    gameState.returningToQuestion = false;
    gameState.upcomingStarted = false;
    const q = gameState.playlist[gameState.questionIndex];
    if (gameState.mode === 'pk') $('pkGamePool').textContent =
        (pkRound?.label || '联机') + ' · ' + (gameState.questionIndex + 1) + '/' + gameState.playlist.length;
    gameState.hints = { h1: false, h2: false };
    gameState.correctAnime = q.anime;
    gameState.currentSong = q;
    gameState.lastAudioResult = null;
    gameState.isLocked = false;
    audio.pause();
    gameState.isPlaying = false;
    $('visualizer').classList.add('hidden');
    $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
    setQuizMediaState('searching', '正在搜索音频…');
    startQuestionLoad();
    progressFill.style.width = '0%';
    $('playerTimeCurrent').textContent = '00:00';
    $('songInfo').classList.remove('show');
    $('reviewDetailBtn').style.display = 'none';
    $('qNum').textContent = gameState.questionIndex + 1;
    animateScore($('scoreText'), gameState.correctCount);
    updateNavButtons();
    const signal = gameState.questionLoad?.controller.signal;
    const prepared = gameState.audioPrefetch.take(q, signal);
    if (!prepared) warmEmbeddedPlayer(q);
    const lookup = () => fetchAudio(q.title, q.artist, q.anime, q.type, signal, q);
    const resolved = prepared ? prepared.then(result => {
        if (gen !== gameState.fetchGeneration) return null;
        return usablePrepared(q, result) ? result : lookup();
    }) : lookup();
    gameState.guessType = gameState.mode === 'pk' ? 'anime' : questionPlan(q).type;
    renderHintBar();
    renderOptions(q);
    // Also make progress when the foreground lookup is stuck. Give it the
    // first network slot; a quickly playing question fills the queue sooner.
    setTimeout(() => {
        if (gen !== gameState.fetchGeneration || gameState.upcomingStarted) return;
        gameState.upcomingStarted = true;
        prepareUpcoming();
    }, 450);
    resolved.catch(() => null).then(result => {
        if (gen !== gameState.fetchGeneration) return;
        if (!result) {
            // B站源失败提示分级：代理不可达/取流被风控（首次给操作指引，后续简短）vs 普通失败
            const biliBroken = biliProxyState.reason === 'proxy-down' || biliProxyState.reason === 'no-stream';
            if (audioSourcePref === 'bilibili-only' && biliBroken) {
                if (!biliProxyState.notified) {
                    biliProxyState.notified = true;
                    skipUnplayableQuestion('B站音频获取失败');
                } else {
                    skipUnplayableQuestion('B站代理不可用');
                }
            } else {
                skipUnplayableQuestion('这首歌暂无可用音源');
            }
            return;
        }
        prepareQuestionAudio(result, gen);
    });
}

function sourceLabel(source) {
    if (source === 'local') return '本机音频';
    if (source === 'bilibili') return 'B站源';
    if (source === 'youtube') return 'YouTube源';
    if (source === 'itunes') return 'iTunes源';
    return '音源搜索';
}

function prepareQuestionAudio(result, generation) {
    if (generation !== gameState.fetchGeneration) return;
    gameState.lastAudioResult = result;
    gameState.isPlaying = false;
    rememberResolvedAudio(gameState.currentSong, result);
    const label = sourceLabel(result.source);
    const hasOtherSource = result.alternatives?.some(item => item.source !== result.source);
    if (result.url.startsWith('yt:')) {
        const videoId = result.url.slice(3);
        quizYT.active = true;
        quizYT.videoId = videoId;
        quizYT.paused = false;
        quizYT.waiting = true;
        setQuizMediaState('buffering', `音频已找到 · 正在准备${label}播放器`);
        if (hasOtherSource) armQuizMediaTimeout('YouTube启动较慢，尝试备用录音', 5000);
        ensureYouTubeAPI().then(player => {
            if (generation !== gameState.fetchGeneration || quizYT.videoId !== videoId) return;
            // Load & start immediately; onYtStateChange flips to playing when it actually starts.
            if (player && player.loadVideoById && ytReady) {
                player.loadVideoById({ videoId, startSeconds: 0, endSeconds: 30 });
                if (!hasOtherSource) armQuizMediaTimeout('YouTube播放启动超时', 10000, true);
            } else {
                setQuizMediaState('awaiting-play', `音频已找到 · ${label} · 点击播放`);
            }
        }).catch(error => {
            if (generation === gameState.fetchGeneration) recoverQuestionAudio(error.message || 'YouTube播放器不可用');
        });
        return;
    }
    quizYT.active = false;
    quizYT.videoId = null;
    setQuizMediaState('buffering', `正在缓冲 · ${label}`);
    const buffered = quizBuffer.activate(audio, gameState.currentSong, result);
    armQuizMediaTimeout(`${label}缓冲超时`);
    if (buffered) {
        audio = buffered;
        if (audio.readyState >= 3) audio.oncanplay();
    } else {
        audio.src = result.url;
    }
}

function skipUnplayableQuestion(message, failed = true) {
    const generation = ++gameState.fetchGeneration;
    stopQuestionLoad();
    clearQuizMediaTimeout();
    if (failed && gameState.mode === 'single') {
        recordLocalAudioCheck(gameState.currentSong, 'failed', gameState.lastAudioResult?.source || audioSourcePref || 'default', message);
        noteSourceFailure(gameState.currentSong, gameState.lastAudioResult?.source || audioSourcePref);
    }
    let replacement = null;
    if (gameState.mode === 'single') {
        gameState.failedQuestionSongs ||= [];
        gameState.failedQuestionSongs.push(gameState.currentSong);
        const lastPlayed = loadRecentGames().at(-1)?.at(-1);
        replacement = pickReplacementSong(shuffle([...gameState.activePool]), gameState.playlist,
            gameState.failedQuestionSongs, lastPlayed);
    }
    if (replacement) gameState.playlist[gameState.questionIndex] = replacement;
    else {
        gameState.skipped?.set(gameState.questionIndex, { guessType: gameState.guessType, message });
        gameState.questionIndex++;
    }
    const status = `${message}${replacement ? '，已换另一首' : '，已跳过此题'}`;
    setQuizMediaState('failed', status);
    stopQuizYT();
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    notify(status);
    setTimeout(() => {
        if (generation === gameState.fetchGeneration) loadQuestion();
    }, 0);
}

async function recoverQuestionAudio(reason) {
    if (gameState.recoveringAudio || gameState.isLocked || gameState.mediaState === 'failed' || !gameState.currentSong) return;
    gameState.recoveringAudio = true;
    startQuestionLoad();
    clearQuizMediaTimeout();
    const failedSource = gameState.lastAudioResult?.source || null;
    if (failedSource === 'bilibili' && gameState.lastAudioResult?.bvid) {
        gameState.failedBiliVideos.add(gameState.lastAudioResult.bvid);
    } else if (failedSource === 'youtube' && gameState.lastAudioResult?.ytVideoId) {
        if (!gameState.failedYtVideos) gameState.failedYtVideos = new Set();
        gameState.failedYtVideos.add(gameState.lastAudioResult.ytVideoId);
    } else if (failedSource === 'itunes' && gameState.lastAudioResult.url) {
        gameState.failedItunesUrls.add(gameState.lastAudioResult.url);
    } else if (failedSource) {
        gameState.failedAudioSources.add(failedSource);
    }
    noteSourceFailure(gameState.currentSong, failedSource);
    recordLocalAudioCheck(gameState.currentSong, 'failed', failedSource || audioSourcePref, reason);
    if (failedSource === 'bilibili' && gameState.lastAudioResult?.bvid) bilibiliAudioCache.delete(gameState.lastAudioResult.bvid);
    gameState.mediaRetryCount++;
    if (gameState.mediaRetryCount > 5) {
        gameState.recoveringAudio = false;
        skipUnplayableQuestion('所有音频来源均不可用');
        return;
    }

    const song = gameState.currentSong;
    const generation = ++gameState.fetchGeneration;
    stopQuizYT();
    audio.pause();
    setQuizMediaState('switching', `${reason}，正在自动换源…`);
    const cacheKey = `${song.title}|${song.anime}`;
    forgetResolvedAudio(song);
    let result = null;
    try {
        result = await fetchAudioInner(
            song.title, song.artist, song.anime, cacheKey, gameState.failedAudioSources, song.type || '', audioSourcePref,
            { yt: gameState.failedYtVideos, bili: gameState.failedBiliVideos, itunes: gameState.failedItunesUrls },
            gameState.questionLoad?.controller.signal, song, gameState.lastAudioResult?.alternatives || []
        );
    } catch (error) {
        console.error('[Audio] automatic recovery failed:', error);
    }
    if (generation !== gameState.fetchGeneration) return;
    gameState.recoveringAudio = false;
    if (!result) {
        skipUnplayableQuestion('没有可用的备用音频');
        return;
    }
    prepareQuestionAudio(result, generation);
}

async function retryQuestionAudio() {
    if (gameState.recoveringAudio || gameState.isLocked || !gameState.currentSong) return;
    gameState.recoveringAudio = true;
    stopQuestionLoad();
    startQuestionLoad();
    gameState.youtubeUnavailableUntil = 0;
    clearQuizMediaTimeout();
    const song = gameState.currentSong;
    const generation = ++gameState.fetchGeneration;
    stopQuizYT();
    audio.pause();
    gameState.isPlaying = false;
    gameState.failedAudioSources = new Set();
    gameState.failedBiliVideos = new Set();
    gameState.failedYtVideos = new Set();
    gameState.failedItunesUrls = new Set();
    gameState.mediaRetryCount = 0;
    const cacheKey = `${song.title}|${song.anime}`;
    forgetResolvedAudio(song);
    if (gameState.lastAudioResult?.bvid) bilibiliAudioCache.delete(gameState.lastAudioResult.bvid);
    setQuizMediaState('switching', '正在重新加载音频…');
    let result = null;
    try {
        result = await fetchAudioInner(song.title, song.artist, song.anime, cacheKey, new Set(), song.type || '',
            audioSourcePref, undefined, gameState.questionLoad?.controller.signal);
    } catch (error) {
        console.error('[Audio] manual reload failed:', error);
    }
    if (generation !== gameState.fetchGeneration) return;
    gameState.recoveringAudio = false;
    if (!result) {
        skipUnplayableQuestion('重新加载失败');
        return;
    }
    prepareQuestionAudio(result, generation);
}

function buildBiliProxyUrl(cdnUrl, backupUrl = '', bvid = '') {
    const base = window.BILI_WORKER_URL;
    const backup = backupUrl ? `&backup=${encodeURIComponent(backupUrl)}` : '';
    if (base.includes('localhost') || base.includes('127.0.0.1')) {
        return `${base}/stream?url=${encodeURIComponent(cdnUrl)}${backup}`;
    }
    const video = bvid ? `&bvid=${encodeURIComponent(bvid)}` : '';
    return `${base}/api/search?stream=${encodeURIComponent(cdnUrl)}${backup}${video}`;
}

// In-flight dedup: concurrent fetchAudio calls for the same song share one
// network pipeline — rapid question navigation used to fire duplicate searches.
const fetchAudioInFlight = new Map();
const resolvedAudioCache = new Map();
function audioResultKey(title, artist, anime, type, preference = audioSourcePref) {
    return [title, artist, anime, type, preference].map(value => String(value || '')).join('|');
}
function rejectionKey(song, candidate) {
    if (!candidate) return '';
    const id = candidate.source === 'youtube' ? candidate.ytVideoId || candidate.videoId :
        candidate.source === 'bilibili' ? candidate.bvid : candidate.source === 'itunes' ? candidate.url : '';
    return id ? JSON.stringify([song.title, song.artist, song.anime, song.type || '', candidate.source, id]) : '';
}
function isRejectedAudio(song, candidate) {
    return rejectedAudio.has(rejectionKey(song, candidate));
}
function forgetResolvedAudio(song) {
    if (!song) return;
    resolvedAudioCache.delete(audioResultKey(song.title, song.artist, song.anime, song.type || ''));
}
function rememberResolvedAudio(song, result) {
    if (song && result?.url && result.source !== 'local') {
        result.resolvedAt = Date.now();
        resolvedAudioCache.set(audioResultKey(song.title, song.artist, song.anime, song.type || ''), result);
    }
}

// ---- Progressive, recoverable per-source failure tracking (this session) ----
// Keyed by trackKey + source. A source gets a small escalating penalty on repeated failures
// and is fully restored once it plays successfully. Nothing here is persisted, so a failure
// never permanently demotes a source (also resets on reload).
const sourceFailures = new Map(); // trackKey|source -> count
function sourceFailureKey(song, source) { return `${trackKey(song)}|${source}`; }
function noteSourceFailure(song, source) {
    if (!song || !source) return;
    const k = sourceFailureKey(song, source);
    sourceFailures.set(k, (sourceFailures.get(k) || 0) + 1);
}
function noteSourceSuccess(song, source) {
    if (!song || !source) return;
    sourceFailures.delete(sourceFailureKey(song, source));
}
function sourceFailurePenalty(song, source) {
    const n = sourceFailures.get(sourceFailureKey(song, source)) || 0;
    if (n <= 0) return 0;
    return n >= 3 ? 30 : n === 2 ? 20 : 10;
}

async function fetchAudio(title, artist, anime, songType = '', signal = null, requestedSong = null) {
    if (requestedSong?.origin === 'personal') return signal?.aborted ? null : personalTracks.audio(requestedSong);
    if (signal?.aborted) return null;
    const cacheKey = `${title}|${anime}`;
    const type = songType || gameState.currentSong?.type || '';
    const preference = audioSourcePref;
    const inFlightKey = audioResultKey(title, artist, anime, type, preference);
    const cached = resolvedAudioCache.get(inFlightKey);
    const maxAge = cached?.source === 'bilibili' ? 20 * 60 * 1000 : 6 * 60 * 60 * 1000;
    const identity = { title, artist, anime, type };
    if (cached && !isRejectedAudio(identity, cached) && !(cached.source === 'youtube' && Date.now() < (gameState.youtubeUnavailableUntil || 0)) &&
        Date.now() - (cached.resolvedAt || 0) < maxAge) return cached;
    if (cached) resolvedAudioCache.delete(inFlightKey);
    if (!signal && fetchAudioInFlight.has(inFlightKey)) return fetchAudioInFlight.get(inFlightKey);
    const p = fetchAudioInner(title, artist, anime, cacheKey, new Set(), type, preference, {}, signal, requestedSong)
        .then(result => {
            if (signal?.aborted || isRejectedAudio(identity, result)) return null;
            if (result?.url) { result.resolvedAt = Date.now(); resolvedAudioCache.set(inFlightKey, result); }
            return result;
        });
    if (signal) return p;
    p.then(() => fetchAudioInFlight.delete(inFlightKey), () => fetchAudioInFlight.delete(inFlightKey));
    fetchAudioInFlight.set(inFlightKey, p);
    return p;
}

async function searchQuizItunesCandidates(song, signal = null) {
    if (signal?.aborted) return [];
    const terms = audioSearchQueries(song).itunes;
    const results = await Promise.any(terms.map(async term => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), ITUNES_TIMEOUT);
        try {
            const response = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=10&country=JP`, { signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal });
            if (!response.ok) throw new Error('iTunes search unavailable');
            const candidates = ((await response.json()).results || []).filter(item => item.previewUrl).map(item => ({
                source: 'itunes', url: item.previewUrl, title: item.trackName, artist: item.artistName, album: item.collectionName
            }));
            const matches = rankAudioCandidates(song, candidates.filter(item => !isRejectedAudio(song, item)));
            if (!matches.length) throw new Error('No matching iTunes recording');
            return matches;
        } finally { clearTimeout(timer); }
    })).catch(() => []);
    const seen = new Set();
    return results.filter(item => {
        if (seen.has(item.url)) return false;
        seen.add(item.url);
        return true;
    });
}

function settleWithin(promise, ms, fallback = null) {
    let timer;
    return Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms); })])
        .finally(() => clearTimeout(timer));
}

async function fetchAudioInner(title, artist, anime, cacheKey, excludedSources = new Set(), songType = gameState.currentSong?.type || '', sourcePreference = audioSourcePref,
    excludedVideos = { yt: gameState.failedYtVideos, bili: gameState.failedBiliVideos }, signal = null, requestedSong = null, preferredCandidates = []) {
    if (signal?.aborted) return null;
    const song = requestedSong || (gameState.currentSong?.title === title && gameState.currentSong?.anime === anime &&
        (!artist || gameState.currentSong.artist === artist) && (!songType || gameState.currentSong.type === songType) ? gameState.currentSong : null) ||
        getAllSongs().find(item => item.title === title && item.anime === anime && (!artist || item.artist === artist) && (!songType || item.type === songType)) ||
        { title, artist, anime, type: songType };
    if (song.origin === 'personal') return excludedSources.has('local') ? null : personalTracks.audio(song);
    const useBili = sourcePreference !== 'itunes-youtube' && !excludedSources.has('bilibili');
    const useOthers = sourcePreference !== 'bilibili-only';
    const useYoutube = () => useOthers && !excludedSources.has('youtube') && Date.now() >= (gameState.youtubeUnavailableUntil || 0);
    const pinned = [];
    if (song.itunesPreviewUrl) pinned.push({ source: 'itunes', url: song.itunesPreviewUrl, title, artist });
    if (song.youtubeVideoId) pinned.push({ source: 'youtube', videoId: song.youtubeVideoId, title, artist });
    if (song.bilibiliVideoId) pinned.push({ source: 'bilibili', bvid: song.bilibiliVideoId, title, artist });
    const allowed = candidate => !isRejectedAudio(song, candidate) && !excludedSources.has(candidate.source) && (
        candidate.source === 'itunes' ? useOthers && !excludedVideos.itunes?.has(candidate.url) : candidate.source === 'youtube'
            ? useYoutube() && !excludedVideos.yt?.has(candidate.videoId)
            : candidate.source === 'bilibili' && useBili && !excludedVideos.bili?.has(candidate.bvid));
    async function resolveCandidate(candidate, alternatives) {
        if (signal?.aborted || !allowed(candidate)) return null;
        if (candidate.source === 'itunes') return { url: candidate.url, source: 'itunes', score: candidate.score,
            itunesTrack: candidate.title, itunesArtist: candidate.artist, alternatives };
        if (candidate.source === 'youtube') return { url: `yt:${candidate.videoId}`, source: 'youtube', score: candidate.score,
            ytVideoId: candidate.videoId, alternatives };
        // Leave time for an already identified recording on another permitted service.
        const hasBackup = alternatives.some(item => item.source !== 'bilibili' && allowed(item));
        const info = await getBilibiliAudioUrl(candidate.bvid, signal, hasBackup ? 3000 : undefined);
        if (!info?.url || signal?.aborted || !allowed(candidate)) return null;
        biliProxyState.down = false;
        biliProxyState.reason = null;
        return { url: buildBiliProxyUrl(info.url, info.backupUrl, candidate.bvid), source: 'bilibili', score: candidate.score,
            bvid: candidate.bvid, biliTitle: candidate.title, biliDuration: info.duration, alternatives };
    }
    const saved = [...pinned, ...rankAudioCandidates(song, preferredCandidates, { requireRelation: true })].filter(allowed);
    // An already verified Apple preview needs no proxy lookup.
    for (const candidate of [...saved.filter(item => item.source === 'itunes'), ...saved.filter(item => item.source === 'bilibili')]) {
        const result = await resolveCandidate(candidate, saved);
        if (result) return result;
    }
    if (signal?.aborted) return null;

    // Start all source searches in parallel.
    const rawItunes = useOthers && !excludedSources.has('itunes') ? searchQuizItunesCandidates(song, signal) : Promise.resolve([]);
    const savedYoutube = saved.filter(item => item.source === 'youtube');
    if (savedYoutube.length) {
        const direct = await settleWithin(rawItunes, 1500, []);
        const choices = [...rankAudioCandidates(song, direct || []), ...savedYoutube];
        for (const candidate of choices) {
            const result = await resolveCandidate(candidate, choices);
            if (result) return result;
        }
    }
    const rawYt = useYoutube() ? searchQuizYouTubeCandidates(song, signal) : Promise.resolve([]);
    const rawBili = useBili ? settleWithin(searchBilibili(anime, title, artist, songType, song, signal), BILI_SEARCH_BUDGET)
        : Promise.resolve(null);

    // Incremental gather: converge fast after the first source settles + a grace window,
    // but keep waiting (up to the hard cap) while there is still no viable candidate.
    const gathered = { itunes: [], youtube: [], bili: null };
    const wrap = (k, p) => Promise.resolve(p).then(v => ({ k, v }), e => ({ k, e }));
    const entries = [
        { k: 'itunes', p: wrap('itunes', rawItunes) },
        { k: 'youtube', p: wrap('youtube', rawYt) },
        { k: 'bili', p: wrap('bili', rawBili) }
    ];
    const buildCandidates = () => {
        const list = [
            ...gathered.itunes,
            ...gathered.youtube.filter(item => !excludedVideos.yt?.has(item.videoId))
        ];
        if (gathered.bili) {
            for (const item of [gathered.bili, ...(gathered.bili._alternates || [])]) {
                if (!excludedVideos.bili?.has(item.bvid)) list.push({
                    source: 'bilibili', bvid: item.bvid, title: item.title, artist: item.author || ''
                });
            }
        }
        return list.filter(allowed);
    };
    const bestScoreNow = () => {
        const ranked = rankAudioCandidates(song, buildCandidates().map(c => ({
            ...c, failurePenalty: sourceFailurePenalty(song, c.source)
        })));
        return ranked.length ? ranked[0].score : -Infinity;
    };
    const gatherStart = performance.now();
    let firstAt = null;
    while (entries.length) {
        if (signal?.aborted) return null;
        const hardLeft = GATHER_HARD - (performance.now() - gatherStart);
        if (hardLeft <= 0) break;
        const races = entries.map(e => e.p);
        if (firstAt !== null) {
            const gLeft = GATHER_GRACE - (performance.now() - firstAt);
            if (gLeft > 0) races.push(new Promise(res => setTimeout(() => res({ k: '__grace__' }), gLeft)));
        }
        const out = await settleWithin(Promise.race(races), hardLeft, { k: '__deadline__' });
        if (out.k === '__deadline__') break;
        if (out?.k === '__grace__') {
            // Grace elapsed: converge if any viable candidate exists (even weak); otherwise
            // keep waiting for a slower source.
            if (bestScoreNow() >= 0) break;
            firstAt = null;
            continue;
        }
        if (firstAt === null) firstAt = performance.now();
        if (out.k === 'itunes') gathered.itunes = out.e ? [] : (out.v || []);
        if (out.k === 'youtube') gathered.youtube = out.e ? [] : (out.v || []);
        if (out.k === 'bili') gathered.bili = out.e ? null : out.v;
        const i = entries.findIndex(e => e.k === out.k);
        if (i >= 0) entries.splice(i, 1);
        // Strong, high-confidence candidate (verified relation) → converge immediately.
        if (bestScoreNow() >= STRONG_SCORE && !entries.some(entry => entry.k === 'itunes')) break;
    }
    const candidates = buildCandidates();
    const ranked = rankAudioCandidates(song, candidates.map(candidate => ({
        ...candidate, failurePenalty: sourceFailurePenalty(song, candidate.source)
    })));
    const alternatives = rankAudioCandidates(song, candidates, { requireRelation: true }).slice(0, 8);
    for (const candidate of ranked) {
        const result = await resolveCandidate(candidate, alternatives);
        if (result) return result;
    }
    return null;
}

function getGuessValue(song, guessType) {
    if (guessType === 'song') return song.titleCN || song.title;
    if (guessType === 'artist') return song.artist;
    return animeLabel(song);
}

function animeLabel(song) {
    return song.animeCN || song.anime;
}

function buildWrongOptions(song, guessType) {
    return scoreOptions(song, guessType, gameState.optionPool || gameState.activePool, gameState.mode === 'single');
}

function scoreOptions(song, guessType, optionPool, single = true) {
    if (guessType === 'song') {
        const answer = song.titleCN || song.title;
        // 干扰项排除同番剧、同歌手（不足 3 个时放宽同歌手，保持不同番剧）
        const pool = optionPool.filter(s => s.anime !== song.anime && (s.artist || '') !== (song.artist || ''));
        let titles = [...new Set(pool.map(s => s.titleCN || s.title).filter(t => t && t !== answer))];
        if (titles.length < 3) {
            const loose = [...new Set(optionPool.filter(s => s.anime !== song.anime).map(s => s.titleCN || s.title).filter(t => t && t !== answer))];
            titles = [...new Set([...titles, ...loose])];
        }
        return shuffle(titles).slice(0, 3);
    }
    if (guessType === 'artist') {
        const artists = [...new Set(optionPool.map(s => s.artist).filter(a => a && a !== song.artist))];
        return shuffle(artists).slice(0, 3);
    }
    const keyForTitle = animeAnswerKeyFor(optionPool);
    const answerKey = keyForTitle(animeLabel(song));
    const contextFor = entry => {
        if (!single) return [];
        const value = ANIME_QUESTION_CONTEXT[entry.anilistId] ?? ANIME_QUESTION_CONTEXT[animeLabel(entry)];
        return Array.isArray(value) ? value : [];
    };
    const [quarter, ...themes] = contextFor(song);
    const answerQuarter = song.season || quarter;
    const candidates = new Map();
    for (const entry of optionPool) {
        const label = animeLabel(entry);
        if (!label) continue;
        const key = keyForTitle(label);
        if (key === answerKey) continue;
        const [release, ...otherThemes] = contextFor(entry);
        const sameQuarter = single && answerQuarter && answerQuarter === (entry.season || release);
        const overlap = otherThemes.filter(theme => themes.includes(theme)).length;
        const similarity = overlap ? overlap / (themes.length + otherThemes.length - overlap) : 0;
        const score = (sameQuarter ? 2 : 0) + similarity;
        if (score > (candidates.get(key)?.score ?? -1)) candidates.set(key, { label, score });
    }
    return shuffle([...candidates.values()]).sort((a, b) => b.score - a.score).slice(0, 3).map(item => item.label);
}

function renderOptions(song) {
    const answer = getGuessValue(song, gameState.guessType);
    const opts = gameState.mode === 'pk' ? gameState.pkChoices[gameState.questionIndex]
        : gameState.plans?.get(song)?.options || shuffle([...buildWrongOptions(song, gameState.guessType), answer]);
    const grid = $('optionsGrid');
    const reuse = grid.children?.length === opts.length && grid.firstElementChild?.classList.contains('opt-btn');
    if (!reuse) grid.innerHTML = '';
    opts.forEach((opt, i) => {
        const btn = reuse ? grid.children[i] : document.createElement('button');
        btn.className = 'opt-btn';
        btn.textContent = opt;
        btn.dataset.key = i + 1;
        delete btn.dataset.answerMark;
        btn.removeAttribute?.('aria-label');
        btn.style.animationDelay = '0s';
        btn.disabled = gameState.mediaState !== 'ready' && gameState.mediaState !== 'playing';
        btn.onclick = () => handleAnswer(btn, opt);
        if (!reuse) grid.appendChild(btn);
    });
}

// =====================================================================
// Hint System（提示系统：每题 2 个提示，使用后本题得分打折）
// =====================================================================
const HINT_LABELS = {
    anime: { h1: '歌手', h2: '番剧年份' },
    song:  { h1: '歌手', h2: '番剧' },
    artist:{ h1: '歌名', h2: '番剧' },
};

function getHintContent(song, guessType, which) {
    const label = HINT_LABELS[guessType][which];
    if (label === '番剧年份') {
        const name = animeLabel(song);
        const context = ANIME_QUESTION_CONTEXT[song.anilistId] ?? ANIME_QUESTION_CONTEXT[name];
        const year = song.releaseYear ?? ANIME_PREMIERE_YEARS[name] ?? (context?.[0] || song.season || '').slice(0, 4);
        return /^\d{4}$/.test(year) ? `番剧年份：${year} 年` : '';
    }
    if (label === '歌手') return song.artist ? '歌手：' + song.artist : '';
    if (label === '歌名') return '歌名：' + (song.titleCN || song.title);
    return '番剧：' + animeLabel(song);
}

function renderHintBar() {
    const bar = $('hintBar');
    if (!bar) return;
    if (gameState.mode === 'pk') { bar.classList.add('hidden'); return; }
    bar.classList.remove('hidden');
    const { currentSong, guessType } = gameState;
    const labels = HINT_LABELS[guessType];
    const hasSecondHint = !!getHintContent(currentSong, guessType, 'h2');
    bar.innerHTML = '<span class="hint-label">提示</span>'
        + '<button class="hint-btn" id="hintBtn1">💡 ' + labels.h1 + '</button>'
        + '<button class="hint-btn" id="hintBtn2"' + (hasSecondHint ? '>💡 ' + labels.h2 : ' disabled>首播年份未知') + '</button>';
    if (!getHintContent(currentSong, guessType, 'h1')) {
        $('hintBtn1').textContent = '歌手未知';
        $('hintBtn1').disabled = true;
    }
    $('hintBtn1').onclick = () => useHint('h1');
    $('hintBtn2').onclick = () => useHint('h2');
}

function useHint(which) {
    if (gameState.isLocked || gameState.hints[which]) return;
    const btn = $(which === 'h1' ? 'hintBtn1' : 'hintBtn2');
    if (!btn) return;
    const content = getHintContent(gameState.currentSong, gameState.guessType, which);
    if (!content) return;
    gameState.hints[which] = true;
    btn.textContent = content;
    btn.classList.add('used');
    btn.disabled = true;
}

function matchesQuizAnswer(value, answer, type) {
    if (value === answer) return true;
    if (type !== 'anime') return false;
    const pool = gameState.optionPool || gameState.activePool || [gameState.currentSong];
    const keyForTitle = animeAnswerKeyFor(pool);
    return keyForTitle(value) === keyForTitle(answer);
}

function markAnswerOption(button, correctValue, selected, type = gameState.guessType) {
    button.disabled = true;
    const correct = matchesQuizAnswer(button.textContent, correctValue, type);
    if (!correct && !selected) return;
    if (correct) button.classList.add(selected ? 'correct' : 'reveal');
    else button.classList.add('wrong');
    const mark = [correct && '正确答案', selected && '你选的'].filter(Boolean).join(' · ');
    button.dataset.answerMark = mark;
    button.setAttribute('aria-label', `${button.textContent}，${mark}`);
}

function handleAnswer(btn, selected) {
    if (gameState.isLocked) return;
    if (gameState.mediaState && gameState.mediaState !== 'ready' && gameState.mediaState !== 'playing') return;
    gameState.isLocked = true;
    // 锁定提示按钮
    document.querySelectorAll('.hint-btn').forEach(b => { b.disabled = true; b.classList.add('used'); });
    audio.pause();
    const replayVideoId = gameState.lastAudioResult?.source === 'youtube' ? gameState.lastAudioResult.ytVideoId : null;
    stopQuizYT();
    if (replayVideoId) { quizYT.active = true; quizYT.videoId = replayVideoId; }
    gameState.isPlaying = false;
    $('visualizer').classList.add('hidden');
    $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';

    const correctValue = getGuessValue(gameState.currentSong, gameState.guessType);
    const isCorrect = matchesQuizAnswer(selected, correctValue, gameState.guessType);
    const options = [...document.querySelectorAll('.opt-btn')];
    gameState.answerHistory.push({
        questionIndex: gameState.questionIndex,
        song: gameState.currentSong,
        guessType: gameState.guessType,
        correctValue: correctValue,
        selected: selected,
        isCorrect: isCorrect,
        options: options.map(option => option.textContent),
        scoreSnapshot: gameState.score
    });
    showSongInfo(isCorrect);
    options.forEach(option => markAnswerOption(option, correctValue, option === btn));

    if (isCorrect) {
        beep(523, 0.3);
        flashScreen('#7BC47F'); // Warm green flash for correct answer
        gameState.combo++;
        if (gameState.combo > gameState.maxCombo) gameState.maxCombo = gameState.combo;
        gameState.correctCount++;
        const hintMult = (gameState.hints.h1 && gameState.hints.h2) ? 0.36 : (gameState.hints.h1 || gameState.hints.h2) ? 0.6 : 1;
        gameState.score += Math.round((10 + Math.min(gameState.combo, 5)) * hintMult);
        if (gameState.combo >= 2) {
            showCombo();
            spawnSparkles($('comboArea'));
        }
        if (gameState.mode === 'pk' && roomId) {
            update(ref(db, 'rooms/' + roomId), {
                [`scores/${user.uid}`]: gameState.score
            }).catch(error => reportPKError('同步分数', error));
        }
    } else {
        beep(200, 0.3, 'sawtooth');
        flashScreen('#E87D7D'); // Warm red flash for wrong answer
        gameState.combo = 0;
        $('comboArea').innerHTML = '';
    }

    animateScore($('scoreText'), gameState.correctCount);
    animateScore($('myScoreText'), gameState.score);
    updateNavButtons();
}

function showSongInfo(isCorrect) {
    const song = gameState.currentSong;
    const title = song.titleCN || song.title;
    const badge = $('resultBadge');

    $('songTitle').textContent = title;
    $('songAnime').textContent = animeLabel(song);
    $('songArtist').textContent = song.artist;

    if (isCorrect) {
        badge.className = 'result-badge correct';
        badge.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px;margin-right:2px;"><polyline points="20 6 9 17 4 12"/></svg>正确';
    } else {
        badge.className = 'result-badge wrong';
        badge.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" style="vertical-align:-2px;margin-right:2px;"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>错误';
    }
    $('rejectAnswerAudio').disabled = !gameState.lastAudioResult || gameState.lastAudioResult.source === 'local';
    $('songInfo').classList.add('show');
    $('reviewDetailBtn').style.display = '';
    $('gameAudioPanel').classList.add('answered');
    showAnimeDetail(song, { auto: true });
}

function showCombo() {
    $('comboArea').innerHTML = `<span class="combo-text"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px;margin-right:2px;"><path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/></svg>${gameState.combo} COMBO!</span>`;
}

// =====================================================================
// Playback Controls
// =====================================================================
let playLock = false;
function togglePlay() {
    if (playLock && playLock.generation === gameState.fetchGeneration) {
        if (!gameState.isPlaying) return;
        playLock = false;
    }
    if (gameState.isPlaying) {
        if (quizYT.active) {
            quizYT.paused = true;
            if (ytPlayer && ytPlayer.pauseVideo) ytPlayer.pauseVideo();
            clearTimeout(quizYT.timer);
            stopQuizProgress();
            clearQuizMediaTimeout();
        } else {
            audio.pause();
        }
        gameState.isPlaying = false;
        setQuizMediaState('ready', `已暂停 · ${sourceLabel(gameState.lastAudioResult?.source)}`);
        $('visualizer').classList.add('hidden');
        $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
    } else {
        if (quizYT.active) {
            quizYT.paused = false;
            quizYT.waiting = true;
            // YouTube quiz playback — play 30s clip
            if (!ytPlayer || !ytReady || !quizYT.videoId) {
                recoverQuestionAudio('YouTube播放器未就绪');
                return;
            }
            setQuizMediaState('buffering', '正在缓冲 · YouTube源');
            if (ytPlayer.getVideoData?.().video_id === quizYT.videoId && (ytPlayer.getCurrentTime?.() || 0) < 30) {
                ytPlayer.playVideo();
            } else {
                ytPlayer.loadVideoById({ videoId: quizYT.videoId, startSeconds: 0, endSeconds: 30 });
            }
            armQuizMediaTimeout('YouTube播放启动超时', 10000, true);
        } else {
            // Normal iTunes playback
            if ($('fullPlayer')?.style.display !== 'none') {
                stopFullPlayer();
                const quizUrl = gameState.lastAudioResult?.url;
                if (quizUrl && !quizUrl.startsWith('yt:')) audio.src = quizUrl;
                audio.currentTime = 0;
            }
            if (audioContext) audioContext.resume();
            const attempt = { generation: gameState.fetchGeneration };
            playLock = attempt;
            gameState.isPlaying = true;
            $('visualizer').classList.remove('hidden');
            $('playIcon').innerHTML = '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>';
            audio.play().then(() => {
                if (attempt.generation !== gameState.fetchGeneration) return;
                if (playLock !== attempt || !gameState.isPlaying) return;
                playLock = false;
                setQuizMediaState('playing', `正在播放 · ${sourceLabel(gameState.lastAudioResult?.source)}`);
            }).catch(error => {
                if (attempt.generation !== gameState.fetchGeneration) return;
                if (playLock !== attempt) return;
                playLock = false;
                gameState.isPlaying = false;
                $('visualizer').classList.add('hidden');
                $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
                if (error?.name === 'NotAllowedError') setQuizMediaState('awaiting-play', '浏览器需要确认播放 · 点击播放按钮');
                else if (error?.name !== 'AbortError') recoverQuestionAudio('音频播放失败');
            });
        }
    }
}

function stopQuizYT() {
    if (quizYT.timer) { clearTimeout(quizYT.timer); quizYT.timer = null; }
    stopQuizProgress();
    quizYT.active = false;
    quizYT.paused = true;
    quizYT.waiting = false;
    quizYT.videoId = null;
    if (ytPlayer && ytPlayer.stopVideo) ytPlayer.stopVideo();
}

function updateQuizTime(seconds) {
    $('playerTimeCurrent').textContent = formatTime(Math.min(Math.max(seconds || 0, 0), 30)).padStart(5, '0');
}

function startQuizProgress() {
    stopQuizProgress();
    const duration = 30; // quiz clips are 30 seconds
    quizProgressInterval = setInterval(() => {
        if (!ytPlayer || !ytPlayer.getCurrentTime) return;
        const t = ytPlayer.getCurrentTime();
        progressFill.style.width = Math.min(t / duration * 100, 100) + '%';
        updateQuizTime(t);
        if (t >= duration) {
            ytPlayer.pauseVideo();
            gameState.isPlaying = false;
            stopQuizProgress();
            setQuizMediaState('ready', '试听结束 · YouTube源');
        }
    }, 250);
}

function stopQuizProgress() {
    if (quizProgressInterval) { clearInterval(quizProgressInterval); quizProgressInterval = null; }
}

audio.onended = () => {
    if (fpUseAudio) {
        // Full player iTunes mode — update detail player UI
        stopFpAudioProgress();
        $('fpPlayIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
        $('fpWave')?.classList.remove('active');
        $('fpProgressFill').style.width = '0%';
        $('fpProgressDot').style.left = '0%';
        $('fpCurrent').textContent = '0:00';
        return;
    }
    gameState.isPlaying = false;
    if (!quizYT.active && !gameState.isLocked && gameState.mediaState === 'playing') {
        setQuizMediaState('ready', `试听结束 · ${sourceLabel(gameState.lastAudioResult?.source)}`);
    }
    $('visualizer').classList.add('hidden');
    $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
};
audio.ontimeupdate = () => {
    if (!audio.duration) return;
    const lastResult = gameState.lastAudioResult;
    const duration = (lastResult && lastResult.source === 'bilibili') ? 30 : audio.duration;
    progressFill.style.width = (audio.currentTime / duration * 100) + '%';
    if (!fpUseAudio && !gameState.isLocked) updateQuizTime(audio.currentTime);
    // B站 quiz clip → stop at 30s (skip for detail modal full player)
    if (lastResult && lastResult.source === 'bilibili' && !fpUseAudio && audio.currentTime >= 30) {
        audio.pause();
        gameState.isPlaying = false;
        setQuizMediaState('ready', '试听结束 · B站源');
        $('visualizer').classList.add('hidden');
        $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
    }
};
let audioRetryCount = 0;
audio.oncanplay = () => {
    if (fpUseAudio || quizYT.active || gameState.isLocked || gameState.mediaState !== 'buffering') return;
    if (gameState.mode === 'single' && !gameState.viewingHistory) {
        if (!gameState.isPlaying) togglePlay();
        return;
    }
    setQuizMediaState('ready', `音频已就绪 · ${sourceLabel(gameState.lastAudioResult?.source)}`);
};
audio.onstalled = () => {
    if (fpUseAudio || quizYT.active || gameState.isLocked) return;
    if (gameState.mediaState === 'buffering') recoverQuestionAudio('音频连接停滞');
};
audio.onerror = () => {
    if (fpUseAudio) {
        notify(gameState.lastAudioResult?.source === 'bilibili'
            ? 'B站音频线路暂不可用，请稍后重试'
            : '呜喵~ 歌曲音频加载失败了，请稍后重试~');
        return;
    }
    if (quizYT.active || !gameState.currentSong || !audio.error || !['buffering','playing','ready','awaiting-play'].includes(gameState.mediaState)) return;
    audioRetryCount++;
    gameState.isPlaying = false;
    $('visualizer').classList.add('hidden');
    $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
    recoverQuestionAudio('音频加载失败');
};
$('volSlider').oninput = e => { setPlayerVolume(e.target.value); };

// =====================================================================
// Game End
// =====================================================================
function renderPKResult() {
    const win = gameState.score > gameState.opponentScore;
    const draw = gameState.score === gameState.opponentScore;
    const done = gameState.opponentFinished;
    $('recapBtn').textContent = done ? '双方复盘' : '本局复盘';
    $('endEmoji').textContent = !done ? '⏳' : win ? '👑' : draw ? '🤝' : '💀';
    $('endTitle').textContent = !done ? '等待对手完成' : win ? '你赢了！' : draw ? '平局' : '你输了...';
    $('endScore').textContent = `${gameState.score} : ${gameState.opponentScore}`;
    $('endDesc').textContent = !done ? '对手答完后会自动结算，也可以直接返回主页。' : win ? '二次元之神就是你！' : '再接再厉！';
    if (gameState.pkReady) $('endDesc').textContent = '等待对手确认，双方准备后在原房间自动开局。';
    else if (gameState.opponentReady) $('endDesc').textContent = '对手想再来一局，确认后将沿用当前曲库。';
    if (done && win && !gameState.pkCelebrated) {
        gameState.pkCelebrated = true;
        spawnCelebration();
    }
}

async function submitPKResult() {
    const rid = roomId, uid = user.uid, review = gameState.pkReview;
    const room = 'rooms/' + rid;
    const result = { [`scores/${uid}`]: gameState.score, [`finished/${uid}`]: true };
    const picks = encodePKReview(gameState.pkChoices, gameState.answerHistory);
    // Commit the private answer sheet and public result together. Wait for the
    // server acknowledgement before reading, as local room events are optimistic.
    try {
        await update(ref(db), {
            [`${room}/scores/${uid}`]: gameState.score,
            [`${room}/finished/${uid}`]: true,
            [`reviews/${rid}/${uid}`]: { round: gameState.pkRoundNumber, picks }
        });
    } catch (error) {
        if (!pkDenied(error) || rid !== roomId || review !== gameState.pkReview) throw error;
        // Older database installations still support scoring and rematches.
        await update(ref(db, room), result);
        notify('比分已提交，本局未能分享你的答题记录');
    }
    if (rid !== roomId || review !== gameState.pkReview) return;
    review.submitted = true;
    if (!$('v-recap').classList.contains('hidden')) refreshPKReview();
}

function endGame() {
    if (gameState.finished) return;
    gameState.finished = true;
    gameState.audioPrefetch?.cancel(true);
    renderRematchButton();
    $('endModal').classList.add('show');
    const answeredTotal = gameState.answerHistory.length;

    if (gameState.mode === 'pk') {
        gameState.pkFinished = true;
        submitPKResult().catch(error => reportPKError('同步结算', error));
        renderPKResult();
    } else {
        $('recapBtn').textContent = '本局复盘';
        const total = answeredTotal;
        const pct = total > 0 ? gameState.correctCount / total * 100 : 0;
        $('endEmoji').textContent = pct >= 80 ? '🏆' : pct >= 50 ? '🎉' : '💪';
        $('endTitle').textContent = '挑战完成';
        $('endScore').textContent = `${gameState.correctCount} / ${total}`;
        $('endDesc').textContent = pct >= 80 ? '太强了！二次元之神！' : pct >= 50 ? '不错哦！继续加油！' : '加油！多听几首番剧曲吧~';
        if (pct >= 50) spawnCelebration();
    }
    const skippedTotal = gameState.playlist.length - answeredTotal;
    $('endDetail').textContent = `连击 ${gameState.maxCombo} · 答对 ${gameState.correctCount}/${answeredTotal}`
        + (skippedTotal > 0 ? ` · 音频不可用 ${skippedTotal} 题` : '');

    const recs = readRecords();
    recs.push({
        s: gameState.score,
        m: gameState.mode,
        g: gameState.gameMode,
        c: gameState.maxCombo,
        r: gameState.correctCount,
        n: answeredTotal,
        t: new Date().toLocaleDateString('zh-CN')
    });
    recs.sort((a, b) => (b.r || 0) - (a.r || 0));
    try { localStorage.setItem('aq_rec', JSON.stringify(recs.slice(0, 50))); }
    catch { notify('本局成绩未保存，请检查浏览器存储设置。'); }
}

function readRecords() {
    try {
        const rows = JSON.parse(localStorage.getItem('aq_rec') || '[]');
        return Array.isArray(rows) ? rows.filter(row => row && typeof row === 'object') : [];
    } catch { return []; }
}

function restartGame() {
    if (gameState.mode === 'pk') return voteRematch();
    $('endModal').classList.remove('show');
    startMode(gameState.gameMode);
}

function updateRecapSummary() {
    const pk = gameState.mode === 'pk';
    const score = pk ? (gameState.opponentFinished ? '比分 ' : '等待对手 · ') +
        gameState.score + ' : ' + gameState.opponentScore : '单人挑战';
    const ready = !pk ? '' : gameState.pkReady ? ' · 已准备再战' : gameState.opponentReady ? ' · 对手邀请再战，返回结算可接受' : '';
    const rows = pk && gameState.pkReview.rows;
    const other = rows ? ' · 对手答对 ' + rows.filter(row => row.result === 'correct').length +
        ' / ' + rows.filter(row => row.result !== 'skip').length : '';
    $('recapSummary').textContent = score + (pk ? ' · 我答对 ' : ' · 答对 ') +
        gameState.correctCount + ' / ' + gameState.answerHistory.length + other + ready;
}

function reviewLine(label, row) {
    const status = { correct: '答对', wrong: '答错', skip: '跳过' }[row.result];
    return `<b>${label}</b><span>${status}</span><div>${escapeHTML(row.picked || row.reason || '未作答')}</div>`;
}

async function refreshPKReview() {
    const review = gameState.pkReview, rid = roomId;
    updateRecapSummary();
    if (!gameState.opponentFinished || !review.submitted || review.status !== 'idle') return;
    review.status = 'loading';
    $('recapList').querySelectorAll('[data-opponent]').forEach(node => renderOpponentLine(node, review));
    try {
        const snap = await retryPK(() => get(ref(db, `reviews/${rid}/${review.opponent}`)), 'pkReview');
        if (roomId !== rid || gameState.pkReview !== review) return;
        review.rows = decodePKReview(snap.val(), gameState.pkRoundNumber, gameState.pkChoices, gameState.playlist);
        review.status = review.rows ? 'ready' : 'missing';
    } catch (error) {
        review.status = 'error';
        console.warn('[PK] 读取复盘失败', error);
    }
    if (roomId !== rid || gameState.pkReview !== review || $('v-recap').classList.contains('hidden')) return;
    updateRecapSummary();
    // Patch only the opponent lines so filters, scrolling and previews stay intact.
    $('recapList').querySelectorAll('[data-opponent]').forEach(node => renderOpponentLine(node, review));
}

function renderOpponentLine(node, review) {
    const row = review.rows?.[node.dataset.opponent];
    if (row) {
        node.dataset.result = row.result;
        node.innerHTML = reviewLine('对手', row);
    } else {
        node.textContent = !gameState.opponentFinished ? '等待对手交卷' :
            review.status === 'missing' ? '对手未分享本局记录' :
            review.status === 'error' ? '读取失败，重新打开复盘可重试' : '正在同步对手答案…';
    }
}

function recapRows(state) {
    const answers = new Map(state.answerHistory.map(record => [record.questionIndex, record]));
    return state.playlist.map((song, index) => {
        const answer = answers.get(index);
        const skipped = state.skipped?.get(index);
        const type = answer?.guessType || skipped?.guessType || 'anime';
        return {
            song, index, type, result: !answer ? 'skip' : answer.isCorrect ? 'correct' : 'wrong',
            answer: answer?.correctValue || getGuessValue(song, type),
            picked: answer?.selected, reason: skipped?.message || '音频不可用'
        };
    });
}

function openRecap() {
    if (!gameState.finished) return;
    $('endModal').classList.remove('show');
    showView('recap');
    const pk = gameState.mode === 'pk';
    $('recapTitle').textContent = pk ? '双方复盘' : '本局复盘';
    if (pk && gameState.pkReview.status === 'error') gameState.pkReview.status = 'idle';
    const rows = recapRows(gameState);
    const states = { all: '全部', correct: '答对', wrong: '答错', skip: '跳过' };
    const modes = { anime: '猜番剧', song: '猜歌名', artist: '猜歌手' };
    $('recapFilters').innerHTML = Object.entries(states).map(([key, label]) => {
        const count = key === 'all' ? rows.length : rows.filter(row => row.result === key).length;
        return `<button type="button" data-recap-filter="${key}" aria-pressed="${key === 'all'}" ${count ? '' : 'disabled'}>${pk && key !== 'all' ? '我' : ''}${label} ${count}</button>`;
    }).join('');
    $('recapList').innerHTML = rows.map(({ song, index, type, result, answer, picked, reason }) => {
        const key = escapeHTML(trackKey(song));
        const title = escapeHTML(song.titleCN || song.title);
        const anime = escapeHTML(animeLabel(song));
        const info = [song.artist, song.season && seasonLabel(song.season)].filter(Boolean).join(' · ');
        const response = result === 'wrong' ? '你选了 ' + escapeHTML(picked) :
            result === 'skip' ? escapeHTML(reason) : '';
        return `<li class="recap-card" data-result="${result}">
            <div class="recap-line"><strong>第 ${index + 1} 题</strong><span>${modes[type]}</span>${pk ? '' : '<b>' + states[result] + '</b>'}</div>
            <div class="recap-track">
                <div class="library-poster" data-cover-song-key="${key}"><img alt="" loading="lazy" decoding="async"><span aria-hidden="true">♪</span></div>
                <div><h3>${anime}</h3><p><span class="library-track-type">${escapeHTML(song.type || '曲目')}</span> ${title}</p>
                    <small>${escapeHTML(info)}</small></div>
            </div>
            ${pk ? `<div class="recap-player" data-result="${result}">${reviewLine('我', { result, picked, reason })}</div>
                <div class="recap-player" data-opponent="${index}"></div>` : ''}
            <div class="recap-response"><div><strong>正确答案 · ${escapeHTML(answer)}</strong>${!pk && response ? '<p>' + response + '</p>' : ''}</div>
                <button class="library-mini-btn library-preview-btn" type="button" data-action="previewSong" data-song-key="${key}" aria-label="试听 ${title}">试听</button>
            </div>
        </li>`;
    }).join('');
    if (pk) {
        $('recapList').querySelectorAll('[data-opponent]').forEach(node => renderOpponentLine(node, gameState.pkReview));
        refreshPKReview();
    } else updateRecapSummary();
    observeLibraryCovers($('recapList'));
    $('recapTitle').focus({ preventScroll: true });
    window.scrollTo(0, 0);
}

function backToResult() {
    showView('game');
    $('endModal').classList.add('show');
    $('endModal').querySelector('[data-action="showRecap"]').focus();
}

function closeDetailModal() {
    detailRequestId++;
    stopFullPlayer();
    $('animeDetailModal').classList.remove('show');
    detailReturnFocus?.focus();
    detailReturnFocus = null;
}

function nextQuestion() {
    if (!gameState.isLocked && !gameState.viewingHistory) return;
    closeDetailModal();
    if (gameState.viewingHistory) {
        gameState.questionIndex++;
        if (gameState.questionIndex >= gameState.answerHistory.length) {
            gameState.viewingHistory = false;
            gameState.questionIndex = gameState.resumeIndex;
            gameState.returningToQuestion = true;
        }
        loadQuestion();
    } else {
        gameState.questionIndex++;
        loadQuestion();
    }
}

function prevQuestion() {
    const position = gameState.viewingHistory ? gameState.questionIndex :
        gameState.answerHistory.length - (gameState.isLocked ? 1 : 0);
    if (position <= 0) return;
    if (!gameState.viewingHistory) gameState.resumeIndex = gameState.questionIndex + Number(gameState.isLocked);
    gameState.viewingHistory = true;
    closeDetailModal();
    gameState.questionIndex = position - 1;
    loadQuestion();
}

function updateNavButtons() {
    const prevBtn = $('prevQuestionBtn');
    const nextBtn = $('nextQuestionBtn');
    if (prevBtn) {
        const previous = gameState.viewingHistory ? gameState.questionIndex :
            gameState.answerHistory.length - (gameState.isLocked ? 1 : 0);
        prevBtn.style.display = previous > 0 ? '' : 'none';
    }
    if (nextBtn) nextBtn.style.display = gameState.viewingHistory ? '' : 'none';
    const primary = $('answerNextBtn');
    primary.disabled = !gameState.isLocked && !gameState.viewingHistory;
    const nextIndex = gameState.viewingHistory && gameState.questionIndex + 1 >= gameState.answerHistory.length
        ? gameState.resumeIndex : gameState.questionIndex + 1;
    primary.textContent = nextIndex >= gameState.playlist.length ? '查看结果 →'
        : gameState.viewingHistory && gameState.questionIndex + 1 >= gameState.answerHistory.length ? '返回当前题 →' : '下一题 →';
}

function renderHistoryOptions(record) {
    const grid = $('optionsGrid');
    grid.innerHTML = '';
    const options = record.options || [animeLabel(record.song)];
    const correctValue = record.correctValue || animeLabel(record.song);
    options.forEach((opt, i) => {
        const btn = document.createElement('button');
        btn.className = 'opt-btn';
        btn.textContent = opt;
        btn.dataset.key = i + 1;
        btn.style.animationDelay = (i * 0.06) + 's';
        markAnswerOption(btn, correctValue, opt === record.selected, record.guessType || 'anime');
        grid.appendChild(btn);
    });
}

// =====================================================================
// Leaderboard
// =====================================================================
function renderLeaderboard() {
    const recs = readRecords();
    const list = $('recordsList');
    if (!recs.length) {
        list.innerHTML = '<p class="empty-state"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-4px;margin-right:4px;"><path d="M18 8h1a4 4 0 0 1 0 8h-1"/><path d="M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z"/><line x1="6" y1="1" x2="6" y2="4"/><line x1="10" y1="1" x2="10" y2="4"/><line x1="14" y1="1" x2="14" y2="4"/></svg>排行榜空空如也喵~ 快来挑战一下证明实力吧！</p>';
        return;
    }
    const medals = ['🥇', '🥈', '🥉'];
    list.innerHTML = recs.slice(0, 10).map((r, i) => `
        <div class="record-item">
            <div class="record-rank">${i < 3 ? medals[i] : (i + 1)}</div>
            <div class="record-info">
                <div class="record-score">✓ ${r.r || 0}${r.n ? '/' + r.n : ''}</div>
                <div class="record-meta">${recordModeLabel(r)} · ${r.t}</div>
            </div>
            <div class="record-detail">🔥${r.c}</div>
        </div>
    `).join('');
}

function recordModeLabel(r) {
    if (r.m === 'pk') return '⚔️ PK';
    return ({ anime: '🎮 猜番剧', song: '🎵 猜歌名', artist: '🎤 猜歌手', mixed: '🔀 混合' })[r.g || 'anime'] || '🎮 单人';
}

let clearingRecords = false;
function clearRecords() {
    if (clearingRecords) return;
    if (!confirm('确定清除所有本地排行榜记录吗？')) return;
    clearingRecords = true;
    try { localStorage.removeItem('aq_rec'); }
    catch { clearingRecords = false; notify('无法清除记录，请检查浏览器存储设置。'); return; }
    renderLeaderboard();
    notify('记录已清除啦喵~');
    setTimeout(() => { clearingRecords = false; }, 500);
}

// =====================================================================
// Utility
// =====================================================================
function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

// =====================================================================
// Filter UI
// =====================================================================
function initFilters() {
    // Type chips (multi-select)
    const typeOptions = [
        { label: 'OP', value: 'OP' },
        { label: 'ED', value: 'ED' },
        { label: '插曲', value: 'IN' },
    ];
    const typeChips = $('typeChips');
    const typeAllBtn = document.createElement('button');
    typeAllBtn.className = 'settings-chip' + (!filterState.types.size ? ' active' : '');
    typeAllBtn.textContent = '全部';
    typeAllBtn.addEventListener('click', () => {
        typeChips.querySelectorAll('.settings-chip').forEach(c => c.classList.remove('active'));
        typeAllBtn.classList.add('active');
        filterState.types.clear();
        updateFilterCount();
    });
    typeChips.appendChild(typeAllBtn);
    typeOptions.forEach(t => {
        const btn = document.createElement('button');
        btn.className = 'settings-chip' + (filterState.types.has(t.value) ? ' active' : '');
        btn.textContent = t.label;
        btn.addEventListener('click', () => {
            if (filterState.types.has(t.value)) {
                filterState.types.delete(t.value);
                btn.classList.remove('active');
            } else {
                filterState.types.add(t.value);
                btn.classList.add('active');
            }
            if (filterState.types.size === 0) {
                typeAllBtn.classList.add('active');
            } else {
                typeAllBtn.classList.remove('active');
            }
            updateFilterCount();
        });
        typeChips.appendChild(btn);
    });

    updateFilterCount();
}

function buildRankingCatalog(pk = false, covers = false) {
    return createRankCatalog(pk ? builtinSongs : getAllSongs(), getWatchedAnimeKeys(),
        getBangumiSongs(), covers ? staticAnimeCover : undefined);
}

let pkRankSettings;
async function editRankedLibrary(pk = false) {
    const session = pkRoomSession;
    try {
        if (!pk) await personalTracks.ready;
        const { openRankEditor } = await import('./rank-editor.mjs?v=3');
        if ($('rankEditor') || (pk && (session !== pkRoomSession || !roomId))) return;
        openRankEditor({
            data: buildRankingCatalog(pk, true), pk,
            personal: pk ? null : personalTracks,
            reloadCatalog() {
                if (libraryPreviewSong?.origin === 'personal') stopLibraryPreview();
                updateFilterCount();
                if (!$('v-library').classList.contains('hidden')) renderLibrary();
                return buildRankingCatalog(false, true);
            },
            saved: (pk && pkRankSettings) || filterState.ranked,
            async apply(settings, songs) {
                if (pk) {
                    if (session !== pkRoomSession || !roomId) return false;
                    const draft = pkLibrary.current(songs);
                    if (!await selectPKPool(draft.id, draft)) return false;
                    pkRankSettings = settings;
                    if (pkEditing) $('pkQuickTab').click();
                    return true;
                }
                filterState.ranked = settings;
                clearExtraFilters();
                setSourceFilter('ranked');
                if (!$('v-library').classList.contains('hidden')) {
                    selectedLibraryTab = 'current';
                    $('libraryCurrentSearch').value = '';
                    libraryPages.current = 0;
                    renderLibrary();
                }
                notify('已应用筛选 · ' + songs.length + ' 首可出题');
                return true;
            }
        });
    } catch (error) {
        console.error('加载曲库筛选失败', error);
        notify('曲库筛选加载失败，请刷新重试');
    }
}

function applyLibraryPreset(id) {
    const preset = LIBRARY_PRESETS.find(item => item.id === id);
    if (id !== 'all' && (!preset || !PRESET_POOLS[id]?.length)) return;
    clearExtraFilters();
    setSourceFilter(id === 'all' ? null : `preset:${id}`);
    if (!$('v-library').classList.contains('hidden')) renderLibrary();
    notify(`已切换到${preset?.label || '全部歌曲'}`);
}

function clearExtraFilters() {
    filterState.types.clear();
    filterState.watchedOnly = false;
    $('typeChips').querySelectorAll('.settings-chip').forEach((button, index) => {
        button.classList.toggle('active', index === 0);
    });
    $('watchedOnlyFilter').checked = false;
    $('libraryOnlyWatched').checked = false;
    try { localStorage.setItem('watched_only_v1', '0'); } catch {}
}

let lastOfficialSource = sourceSelection(filterState.source).group === 'official' ? filterState.source : 'builtin';
const pickerYears = [...new Set(publishedSeasons.map(key => key.slice(0, 4)))];

function showPickerYear(picker, year) {
    if (!pickerYears.includes(year) || picker.dataset.year === year) return;
    picker.dataset.year = year;
    const early = year <= '2010';
    picker.querySelectorAll('[data-picker-year]').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.pickerYear === (early ? 'early' : year)));
    });
    const select = picker.querySelector('select');
    if (select) {
        select.hidden = !early;
        if (early) select.value = year;
    }
    picker.querySelector('.picker-quarter-title').textContent = year + ' 年季度';
    const quarters = [['01', '冬番'], ['04', '春番'], ['07', '夏番'], ['10', '秋番']];
    const mix = picker.id === 'mixSeasonPicker';
    picker.querySelector('.picker-quarters').innerHTML = quarters.flatMap(([month, name]) => {
        const key = year + '-' + month;
        if (!publishedSeasons.includes(key)) return [];
        const label = `<strong>${name}</strong><span>${Number(month)} 月</span>`;
        return mix ? `<label class="picker-quarter"><input type="checkbox" data-mix-source="season:${key}" ${filterState.mix.seasons.includes(key) ? 'checked' : ''}>${label}</label>` :
            `<button type="button" class="picker-quarter" data-source="season:${key}" aria-pressed="${filterState.source === 'season:' + key}">${label}</button>`;
    }).join('');
}

function initQuarterPicker(picker, year) {
    const earlyYears = pickerYears.filter(y => y <= '2010');
    const yearButton = (value, label) => `<button type="button" class="picker-year" data-picker-year="${value}" aria-pressed="false">${label}</button>`;
    picker.innerHTML = `<div class="picker-layout"><div><div class="picker-heading">年份</div><div class="picker-years" role="group" aria-label="浏览年份">
        ${pickerYears.filter(y => y > '2010').map(y => yearButton(y, y)).join('')}
        ${earlyYears.length ? yearButton('early', '2010 及以前') : ''}</div></div>
        <div class="picker-season"><div class="picker-heading"><span class="picker-quarter-title"></span>
        ${earlyYears.length ? `<select aria-label="选择早期年份" hidden>${earlyYears.map(y => `<option value="${y}">${y} 年</option>`).join('')}</select>` : ''}</div>
        <div class="picker-quarters" role="group" aria-label="季度"></div></div></div>`;
    picker.addEventListener('click', event => {
        const value = event.target.closest('[data-picker-year]')?.dataset.pickerYear;
        if (value) showPickerYear(picker, value === 'early' ? picker.querySelector('select').value : value);
    });
    picker.querySelector('select')?.addEventListener('change', event => showPickerYear(picker, event.target.value));
    showPickerYear(picker, year || pickerYears[0]);
}

function setSourceFilter(source) {
    filterState.source = source;
    if (source && source !== 'custom' && source !== 'mix' && source !== 'ranked' && !getPresetId(source)) lastOfficialSource = source;
    try { localStorage.setItem('song_source_mode_v1', source === 'mix' ? 'mix' : 'single'); } catch {}
    if (source?.startsWith('season:')) {
        selectedLibrarySeason = source.slice(7);
        selectedLibraryYear = selectedLibrarySeason.slice(0, 4);
        showPickerYear($('seasonSourceChips'), selectedLibraryYear);
    }
    renderSourceFilter();
    updateFilterCount();
    if (selectedLibraryTab === 'season' && !$('v-library').classList.contains('hidden')) renderSeasonLibrary();
}
function renderSourceFilter() {
    const selected = sourceSelection(filterState.source);
    $('rankLaunch').classList.toggle('active', filterState.source === 'ranked');
    $('officialSourceGroup').classList.toggle('hidden', selected.group !== 'official');
    $('mixSourceGroup').classList.toggle('hidden', selected.group !== 'mix');
    $('seasonSourceChips').classList.toggle('hidden', selected.official !== 'season' || selected.group !== 'official');
    document.querySelectorAll('[data-source-group]').forEach(button => {
        const active = filterState.source !== 'ranked' && button.dataset.sourceGroup === selected.group;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    document.querySelectorAll('[data-official-source]').forEach(button => {
        const active = button.dataset.officialSource === selected.official;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    document.querySelectorAll('[data-source^="season:"]').forEach(button => {
        const active = button.dataset.source === filterState.source;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    document.querySelectorAll('[data-mix-source]').forEach(input => {
        const key = input.dataset.mixSource;
        input.checked = key.startsWith('season:') ? filterState.mix.seasons.includes(key.slice(7)) : !!filterState.mix[key];
    });
    $('mixSeasonCount').textContent = `已选 ${filterState.mix.seasons.length} 季`;
    $('legacyMixNotice').classList.toggle('hidden', !filterState.mix.legacy);
}
function initSourceFilter() {
    const primary = [
        { label: '全部歌曲', group: 'all' },
        { label: '季度番剧', group: 'official' },
        { label: '我的导入', group: 'custom' },
        { label: '自由组合', group: 'mix' }
    ];
    $('sourceChips').innerHTML = primary.map(option => `<button type="button" class="settings-chip" data-source-group="${option.group}">${option.label}</button>`).join('');
    $('officialSourceChips').innerHTML = [
        { label: '全部季度', official: 'all' },
        { label: '选择季度', official: 'season' }
    ].map(option => `<button type="button" class="settings-chip" data-official-source="${option.official}">${option.label}</button>`).join('');
    const seasons = publishedSeasons;
    initQuarterPicker($('seasonSourceChips'), sourceSelection(filterState.source).season?.slice(0, 4));
    $('mixSourceGroup').innerHTML = `<p id="legacyMixNotice" class="library-filter-hint hidden">已保留此前选择的歌曲范围。<button type="button" class="library-mini-btn" data-action="clearLegacyMix">清除这部分歌曲</button></p><div class="mix-general-sources">` + [
        { key: 'imported', label: '我的导入（含 Bangumi）' },
        { key: 'watched', label: '我的追番歌曲' }
    ].map(option => `<label class="library-watch-filter mix-source-option"><input type="checkbox" data-mix-source="${option.key}">${option.label}</label>`).join('') + `</div><div class="library-quick-tools"><span class="library-help" id="mixSeasonCount"></span><button type="button" class="library-mini-btn" data-action="setMixQuarters" data-value="all">全选季度</button><button type="button" class="library-mini-btn" data-action="setMixQuarters" data-value="none">清空季度</button></div><div id="mixSeasonPicker" class="quarter-picker"></div>`;
    initQuarterPicker($('mixSeasonPicker'), filterState.mix.seasons.slice().sort().at(-1)?.slice(0, 4));
    $('sourceChips').addEventListener('click', event => {
        const group = event.target.closest('[data-source-group]')?.dataset.sourceGroup;
        if (!group) return;
        setSourceFilter(group === 'official' ? lastOfficialSource : sourceFromSelection({ group }));
    });
    $('officialSourceChips').addEventListener('click', event => {
        const official = event.target.closest('[data-official-source]')?.dataset.officialSource;
        if (!official) return;
        const previousSeason = sourceSelection(lastOfficialSource).season;
        setSourceFilter(sourceFromSelection({ group: 'official', official, season: previousSeason || seasons[0] }));
    });
    $('seasonSourceChips').addEventListener('click', event => {
        const source = event.target.closest('[data-source]')?.dataset.source;
        if (source) setSourceFilter(source);
    });
    $('mixSourceGroup').addEventListener('change', event => {
        const key = event.target.dataset.mixSource;
        if (!key) return;
        if (key.startsWith('season:')) {
            const season = key.slice(7);
            filterState.mix.seasons = event.target.checked
                ? [...new Set([...filterState.mix.seasons, season])]
                : filterState.mix.seasons.filter(value => value !== season);
        } else filterState.mix[key] = event.target.checked;
        try { localStorage.setItem(SOURCE_MIX_KEY, JSON.stringify(filterState.mix)); } catch {}
        renderSourceFilter();
        updateFilterCount();
    });
    renderSourceFilter();
}

// =====================================================================
// Personal Library (local single-player data only)
// =====================================================================
const CATALOG_LIBRARY_TABS = ['catalog', 'season', 'bangumi'];
let selectedLibrarySeason = null;
let selectedLibraryYear = publishedSeasons[0]?.slice(0, 4) || null;
let selectedLibraryTab = 'current';
let feedbackTargetSong = null;
const libraryPreviewSession = createPreviewSession();
let libraryPreviewState = 'idle';
let libraryPreviewSong = null;
let libraryPreviewSource = '';
let libraryPreviewVideo = '';
let libraryPreviewUrl = '';
let libraryPreviewResult = null;
let libraryPreviewRecovering = false;
let libraryPreviewRetryCount = 0;
let libraryPreviewTimer = null;
const libraryPreviewFailedSources = new Set();
const libraryPreviewFailedVideos = { yt: new Set(), bili: new Set(), itunes: new Set() };

function updateLibraryTrackStatus(song) {
    const status = trackPlaybackStatus(song);
    document.querySelectorAll('[data-track-status-key]').forEach(element => {
        if (element.dataset.trackStatusKey !== trackKey(song)) return;
        element.textContent = status.label;
        element.title = status.detail || '';
        element.classList.toggle('played', status.className === 'played');
        element.classList.toggle('failed', status.className === 'failed');
    });
}

function updateLibraryPreviewUI() {
    const key = libraryPreviewSession.activeKey;
    $('libraryPreviewBanner').classList.toggle('hidden', !key);
    if (!key) return;
    const title = libraryPreviewSong?.titleCN || libraryPreviewSong?.title || '歌曲';
    const labels = {
        searching: `正在搜索「${title}」…`, loading: `正在加载「${title}」…`,
        switching: `正在为「${title}」换源…`,
        playing: `正在试听「${title}」 · ${sourceLabel(libraryPreviewSource)}`,
        paused: `已暂停「${title}」`, ended: `试听结束 · ${title}`,
        ready: `「${title}」已就绪，点击试听按钮播放`,
        failed: `「${title}」暂时无法播放，可反馈音源问题`
    };
    $('libraryPreviewStatus').textContent = labels[libraryPreviewState] || title;
    $('rejectPreviewAudio').hidden = libraryPreviewResult?.source === 'local' || !libraryPreviewResult || !['playing', 'ended', 'paused', 'ready'].includes(libraryPreviewState);
    const link = $('libraryPreviewLink');
    link.classList.toggle('hidden', !libraryPreviewVideo);
    if (libraryPreviewVideo) link.href = libraryPreviewVideo;
    document.querySelectorAll('[data-action="previewSong"]').forEach(button => {
        const active = button.dataset.songKey === key;
        button.setAttribute('aria-pressed', String(active && libraryPreviewState === 'playing'));
        button.textContent = !active ? '试听' : ({ searching: '取消', loading: '加载中', switching: '换源中', playing: '暂停', paused: '继续', ended: '重听', ready: '播放', failed: '重试' })[libraryPreviewState] || '试听';
    });
}

function stopLibraryPreview() {
    libraryPreviewSession.stop();
    const player = $('libraryPreviewAudio');
    player.pause();
    player.removeAttribute('src');
    if (libraryPreviewResult?.source === 'youtube') ytPlayer?.pauseVideo?.();
    clearTimeout(libraryPreviewTimer);
    libraryPreviewTimer = null;
    libraryPreviewSong = null;
    libraryPreviewSource = '';
    libraryPreviewVideo = '';
    libraryPreviewUrl = '';
    libraryPreviewResult = null;
    libraryPreviewRecovering = false;
    libraryPreviewRetryCount = 0;
    libraryPreviewFailedSources.clear();
    libraryPreviewFailedVideos.yt.clear();
    libraryPreviewFailedVideos.bili.clear();
    libraryPreviewFailedVideos.itunes.clear();
    libraryPreviewState = 'idle';
    $('libraryPreviewBanner').classList.add('hidden');
    document.querySelectorAll('[data-action="previewSong"]').forEach(button => { button.textContent = '试听'; button.setAttribute('aria-pressed', 'false'); });
}

async function prepareLibraryPreviewAudio(result, token) {
    if (!libraryPreviewSession.isCurrent(token)) return;
    libraryPreviewResult = result;
    libraryPreviewSource = result.source || '';
    libraryPreviewUrl = result.url;
    libraryPreviewVideo = result.source === 'youtube'
        ? `https://www.youtube.com/watch?v=${encodeURIComponent(result.ytVideoId)}` : '';
    libraryPreviewState = 'loading';
    updateLibraryPreviewUI();
    const hasOtherSource = result.alternatives?.some(item => item.source !== result.source);
    clearTimeout(libraryPreviewTimer);
    libraryPreviewTimer = setTimeout(() => {
        if (!libraryPreviewSession.isCurrent(token) || libraryPreviewState !== 'loading') return;
        if (result.source === 'youtube' && !hasOtherSource) {
            gameState.youtubeUnavailableUntil = Date.now() + 60000;
            gameState.youtubeFailureReason = 'YouTube试听连接超时';
        }
        recoverLibraryPreviewAudio('试听启动超时');
    }, hasOtherSource ? 5000 : 12000);
    if (result.source === 'youtube') {
        try { await ensureYouTubeAPI(); }
        catch { if (libraryPreviewSession.isCurrent(token)) await recoverLibraryPreviewAudio('YouTube播放器不可用'); return; }
        if (!libraryPreviewSession.isCurrent(token)) return;
        ytPlayer.loadVideoById({ videoId: result.ytVideoId, startSeconds: 0, endSeconds: 30 });
        return;
    }
    const player = $('libraryPreviewAudio');
    player.src = result.url;
    player.volume = playerVolume / 100;
    try {
        await player.play();
        if (libraryPreviewSession.isCurrent(token)) clearTimeout(libraryPreviewTimer);
    }
    catch (error) {
        if (!libraryPreviewSession.isCurrent(token) || libraryPreviewRecovering) return;
        clearTimeout(libraryPreviewTimer);
        if (error?.name === 'NotAllowedError') libraryPreviewState = 'ready';
        else if (error?.name !== 'AbortError') return recoverLibraryPreviewAudio('音频无法播放');
        updateLibraryPreviewUI();
    }
}

async function recoverLibraryPreviewAudio(reason, wrongMatch = false) {
    if (!libraryPreviewSong || libraryPreviewRecovering || !libraryPreviewSession.activeKey) return;
    libraryPreviewRecovering = true;
    clearTimeout(libraryPreviewTimer);
    const song = libraryPreviewSong;
    const token = libraryPreviewSession.start(trackKey(song));
    const failed = libraryPreviewResult;
    if (failed?.source === 'youtube' && failed.ytVideoId) libraryPreviewFailedVideos.yt.add(failed.ytVideoId);
    else if (failed?.source === 'bilibili' && failed.bvid) libraryPreviewFailedVideos.bili.add(failed.bvid);
    else if (failed?.source === 'itunes' && failed.url) libraryPreviewFailedVideos.itunes.add(failed.url);
    else if (failed?.source && !wrongMatch) libraryPreviewFailedSources.add(failed.source);
    if (failed?.source === 'youtube') ytPlayer?.pauseVideo?.();
    $('libraryPreviewAudio').pause();
    forgetResolvedAudio(song);
    if (!wrongMatch) recordLocalAudioCheck(song, 'failed', failed?.source || audioSourcePref, reason);
    if (failed?.source === 'bilibili' && failed.bvid) bilibiliAudioCache.delete(failed.bvid);
    if (!wrongMatch) noteSourceFailure(song, failed?.source || audioSourcePref);
    updateLibraryTrackStatus(song);
    libraryPreviewState = 'switching';
    updateLibraryPreviewUI();
    let result = null;
    if (wrongMatch || ++libraryPreviewRetryCount <= 5) {
        try {
            result = await fetchAudioInner(song.title, song.artist, song.anime, `${song.title}|${song.anime}`,
                libraryPreviewFailedSources, song.type || '', audioSourcePref, libraryPreviewFailedVideos, null, song, failed?.alternatives || []);
        } catch (error) { console.warn('[Library] preview recovery failed:', reason, error); }
    }
    if (!libraryPreviewSession.isCurrent(token)) return;
    libraryPreviewRecovering = false;
    if (!result?.url) {
        libraryPreviewState = 'failed';
        updateLibraryPreviewUI();
        return;
    }
    rememberResolvedAudio(song, result);
    await prepareLibraryPreviewAudio(result, token);
}

async function playLibraryPreview(song) {
    if (!song) { notify('这首歌已不在当前曲库中'); return; }
    const key = trackKey(song);
    const player = $('libraryPreviewAudio');
    if (libraryPreviewSession.activeKey === key) {
        if (['searching', 'loading', 'switching'].includes(libraryPreviewState)) { stopLibraryPreview(); return; }
        if (libraryPreviewState === 'playing') {
            if (libraryPreviewSource === 'youtube') ytPlayer?.pauseVideo?.();
            else player.pause();
            libraryPreviewState = 'paused'; updateLibraryPreviewUI(); return;
        }
        if (libraryPreviewSource === 'youtube' && ['paused', 'ended', 'ready'].includes(libraryPreviewState)) {
            if (!ytReady || !ytPlayer) { notify('YouTube 播放器仍在加载，请稍后重试'); return; }
            if (libraryPreviewState === 'ended') ytPlayer.loadVideoById({ videoId: libraryPreviewResult.ytVideoId, startSeconds: 0, endSeconds: 30 });
            else if (libraryPreviewState === 'ready') ytPlayer.playVideo();
            else ytPlayer.playVideo();
            libraryPreviewState = 'loading';
            clearTimeout(libraryPreviewTimer);
            const token = libraryPreviewSession.start(key);
            libraryPreviewTimer = setTimeout(() => {
                if (libraryPreviewSession.isCurrent(token) && libraryPreviewState === 'loading') {
                    gameState.youtubeUnavailableUntil = Date.now() + 60000;
                    gameState.youtubeFailureReason = 'YouTube试听连接超时';
                    recoverLibraryPreviewAudio('YouTube试听连接超时');
                }
            }, 10000);
            updateLibraryPreviewUI(); return;
        }
        if (player.src && ['paused', 'ended', 'ready'].includes(libraryPreviewState)) {
            if (libraryPreviewState === 'ended') player.currentTime = 0;
            try { await player.play(); } catch { libraryPreviewState = 'ready'; updateLibraryPreviewUI(); }
            return;
        }
    }
    stopLibraryPreview();
    libraryPreviewSong = song;
    libraryPreviewState = 'searching';
    const token = libraryPreviewSession.start(key);
    updateLibraryPreviewUI();
    try {
        const result = await fetchAudio(song.title, song.artist, song.anime, song.type, null, song);
        if (!libraryPreviewSession.isCurrent(token)) return;
        if (!result?.url) throw new Error('No audio source');
        await prepareLibraryPreviewAudio(result, token);
    } catch {
        if (!libraryPreviewSession.isCurrent(token)) return;
        libraryPreviewState = 'failed';
        recordLocalAudioCheck(song, 'failed', audioSourcePref || 'default', '未找到可播放音源');
        noteSourceFailure(song, audioSourcePref);
        updateLibraryTrackStatus(song);
        updateLibraryPreviewUI();
    }
}

function findCatalogSong(key) { return getAllSongs().find(song => trackKey(song) === key) || null; }
function seasonLabel(key) { return `${key.slice(0, 4)} 年 ${Number(key.slice(5))} 月`; }
function watchButton(key) {
    const watched = watchedAnimeKeys.includes(key);
    return `<button type="button" class="library-watch-btn${watched ? ' active' : ''}" data-action="toggleWatchedAnime" data-value="${escapeHTML(key)}" aria-pressed="${watched}">${watched ? '✓ 已追' : '+ 加入追番'}</button>`;
}
function animeNativeLabel(anime) {
    return anime.originalTitle && anime.originalTitle !== anime.title
        ? `<div class="library-anime-native">${escapeHTML(anime.originalTitle)}</div>` : '';
}
function trackPlaybackStatus(song) {
    const record = audioChecks.find(entry => entry.key === trackKey(song));
    if (!record) return { label: '待试听', className: '' };
    const checked = new Date(record.at).toLocaleString('zh-CN');
    const detail = `检查于 ${checked}${record.source ? ' · ' + sourceLabel(record.source) : ''}${record.reason ? ' · ' + record.reason : ''}`;
    if (record.status === 'played') return { label: `上次可播${record.source ? ' · ' + sourceLabel(record.source) : ''}`, className: 'played', detail };
    return { label: '上次失败', className: 'failed', detail };
}
const libraryPages = { current: 0, catalog: 0, season: 0, bangumi: 0, watch: 0 };
const LIBRARY_PAGE_SIZE = 24;
const libraryCoverCache = new Map();
const libraryCoverRequests = new Map();
let libraryCoverObserver = null;
function libraryTrackSource(song) {
    if (song.origin === 'personal') return '个人添加';
    if (QUARTER_CATALOG[song.season]?.includes(song)) return seasonLabel(song.season);
    return isBangumiSong(song) ? 'Bangumi 导入' : '自定义导入';
}
function libraryCoverCard(anime, showSource) {
    const posterSongKey = trackKey(anime.song);
    return `<article class="library-cover-card">
        <div class="library-cover-main">
            <div class="library-poster" data-cover-song-key="${escapeHTML(posterSongKey)}"><img alt="" loading="lazy" decoding="async"><span aria-hidden="true">${escapeHTML((anime.title || '♪').slice(0, 1))}</span></div>
            <div class="library-cover-heading"><h3>${escapeHTML(anime.title)}</h3>${animeNativeLabel(anime)}
                <div class="library-cover-count">${anime.tracks.length} 首歌曲${anime.song.season ? ` · ${seasonLabel(anime.song.season)}` : ''}</div>
                ${watchButton(anime.key)}
            </div>
        </div>
        <div class="library-cover-tracks">${anime.tracks.map(song => {
            const key = trackKey(song);
            const status = trackPlaybackStatus(song);
            const source = showSource ? libraryTrackSource(song) : '';
            const showTrackSource = source && source !== (anime.song.season ? seasonLabel(anime.song.season) : '');
            return `<div class="library-cover-track">
                <div class="library-cover-track-name"><div class="library-cover-track-title"><span class="library-track-type">${escapeHTML((song.type || '曲目') + (song.themeSequence > 1 ? song.themeSequence : ''))}</span><strong title="${escapeHTML(song.titleCN || song.title)}">${escapeHTML(song.titleCN || song.title)}</strong></div><div class="library-cover-track-meta"><small title="${escapeHTML(song.artist || '')}">${escapeHTML(song.artist || '')}</small><span class="library-track-status ${status.className}" title="${escapeHTML(status.detail || '')}" data-track-status-key="${escapeHTML(key)}">${escapeHTML(status.label)}</span></div>${showTrackSource ? `<span class="library-track-source">${escapeHTML(source)}</span>` : ''}</div>
                <div class="library-cover-actions"><button type="button" class="library-mini-btn library-preview-btn" data-action="previewSong" data-song-key="${escapeHTML(key)}" aria-label="试听 ${escapeHTML(song.titleCN || song.title)}">试听</button>
                    <button type="button" class="library-mini-btn" data-action="reportSong" data-song-key="${escapeHTML(key)}" aria-label="反馈 ${escapeHTML(song.titleCN || song.title)}">反馈</button></div>
            </div>`;
        }).join('')}</div>
    </article>`;
}
function renderLibraryCoverGrid(id, groups, tab, emptyMessage) {
    const totalPages = Math.max(1, Math.ceil(groups.length / LIBRARY_PAGE_SIZE));
    libraryPages[tab] = Math.min(libraryPages[tab] || 0, totalPages - 1);
    const page = libraryPages[tab];
    const visible = groups.slice(page * LIBRARY_PAGE_SIZE, (page + 1) * LIBRARY_PAGE_SIZE);
    const pager = totalPages > 1 ? `<nav class="library-cover-pager" aria-label="番剧分页">
        <button type="button" class="library-mini-btn" data-action="libraryPage" data-value="${tab}:${page - 1}" ${page === 0 ? 'disabled' : ''}>上一页</button>
        <span>第 ${page + 1} / ${totalPages} 页 · 共 ${groups.length} 部</span>
        <button type="button" class="library-mini-btn" data-action="libraryPage" data-value="${tab}:${page + 1}" ${page === totalPages - 1 ? 'disabled' : ''}>下一页</button>
    </nav>` : '';
    const showSource = CATALOG_LIBRARY_TABS.includes(tab);
    $(id).innerHTML = visible.length ? visible.map(anime => libraryCoverCard(anime, showSource)).join('') + pager : `<div class="library-empty">${escapeHTML(emptyMessage)}</div>`;
    observeLibraryCovers($(id));
    updateLibraryPreviewUI();
}
function observeLibraryCovers(root) {
    if (!libraryCoverObserver && 'IntersectionObserver' in window) {
        libraryCoverObserver = new IntersectionObserver(entries => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                libraryCoverObserver.unobserve(entry.target);
                loadLibraryCover(entry.target);
            }
        }, { rootMargin: '120px' });
    }
    root.querySelectorAll('[data-cover-song-key]').forEach(poster => {
        if (libraryCoverObserver) libraryCoverObserver.observe(poster);
        else loadLibraryCover(poster);
    });
}
async function loadLibraryCover(poster) {
    const song = findCatalogSong(poster.dataset.coverSongKey);
    if (!song) return;
    const key = animeKey(song);
    if (!libraryCoverRequests.has(key)) {
        libraryCoverRequests.set(key, findLibraryCover(song).finally(() => libraryCoverRequests.delete(key)));
    }
    const url = await libraryCoverRequests.get(key);
    if (!poster.isConnected || !url) return;
    const image = poster.querySelector('img');
    image.onload = () => { poster.classList.add('has-image'); };
    image.onerror = () => {
        poster.classList.remove('has-image');
        libraryCoverCache.delete(key);
    };
    image.src = url;
}
function staticAnimeCover(song) {
    return /^https:\/\//i.test(song.coverImage || '') ? song.coverImage
        : SEASONAL_COVERS[song.anilistId] || LEGACY_COVERS[song.anilistId] || '';
}
function isHighConfidenceMatch(result, animeName) {
    if (!result) return false;
    const cn = result.name_cn || '';
    const jp = result.name || '';
    // Exact match
    if (cn === animeName || jp === animeName) return true;
    // Result name starts with search AND search is at least 60% of result name length
    if (cn.startsWith(animeName) && animeName.length >= cn.length * 0.6) return true;
    if (jp.startsWith(animeName) && animeName.length >= jp.length * 0.6) return true;
    // Search starts with result name (e.g. "有时俄语会遮不住" for result "不时轻声地...")
    if (animeName.startsWith(cn) && cn.length >= 2) return true;
    if (animeName.startsWith(jp) && jp.length >= 2) return true;
    return false;
}

async function findLibraryCover(song) {
    if (song.origin === 'personal') return staticAnimeCover(song);
    const key = animeKey(song);
    if (libraryCoverCache.has(key)) return libraryCoverCache.get(key);
    let image = staticAnimeCover(song);
    if (!image && song.anilistId) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), ANILIST_TIMEOUT);
        try {
            const response = await fetch('https://graphql.anilist.co', { method: 'POST',
                headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
                body: JSON.stringify({ query: 'query ($id: Int) { Media(id: $id, type: ANIME) { coverImage { large } } }', variables: { id: Number(song.anilistId) } }) });
            if (response.ok) image = (await response.json()).data?.Media?.coverImage?.large || '';
        } catch {} finally { clearTimeout(timer); }
    }
    if (!image && song.bangumiId) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), BANGUMI_TIMEOUT);
        try {
            const response = await fetch(`https://api.bgm.tv/v0/subjects/${Number(song.bangumiId)}`, { signal: controller.signal });
            if (response.ok) image = (await response.json()).images?.large || '';
        } catch {} finally { clearTimeout(timer); }
    }
    // Known work IDs must never fall through to a fuzzy title match.
    if (!image && !song.anilistId && !song.bangumiId) image = (await searchAniList(song.animeNative || song.anime))?.coverImage?.large || '';
    if (!image && !song.anilistId && !song.bangumiId) {
        const matches = await searchBangumi(animeLabel(song));
        const match = pickBestBGMResult(matches, animeLabel(song));
        if (isHighConfidenceMatch(match, animeLabel(song))) image = match.images?.large || '';
    }
    image = /^https:\/\//i.test(image) ? image : '';
    // Failed lookups are retried when the library is rendered again.
    if (image) libraryCoverCache.set(key, image);
    return image;
}
function renderCurrentLibrary() {
    const pool = uniqueChallengePool(getFilteredSongs());
    const matches = searchLibraryTracks(pool, $('libraryCurrentSearch').value);
    const groups = groupLibrarySongs(matches, animeKey);
    $('libraryCurrentSummary').textContent = `当前可出 ${pool.length} 首 · 搜索找到 ${groups.length} 部番剧 / ${matches.length} 首歌曲`;
    renderLibraryCoverGrid('libraryCurrentResults', groups, 'current', '当前曲库没有匹配的歌曲。可以清除搜索词，或浏览全部曲库。');
}
function renderCatalogLibrary() {
    const matches = searchLibraryTracks(getAllSongs(), $('libraryCatalogSearch').value);
    const groups = groupLibrarySongs(matches, animeKey);
    $('libraryCatalogSummary').textContent = `找到 ${groups.length} 部番剧 / ${matches.length} 首歌曲`;
    renderLibraryCoverGrid('libraryCatalogResults', groups, 'catalog', '没有找到对应歌曲，试试更短的歌名、番剧名或歌手');
}
function renderSeasonLibrary() {
    const tabs = $('librarySeasonTabs');
    const startButton = document.querySelector('[data-action="startSelectedSeason"]');
    const applyButton = $('applyBrowsedSeason');
    applyButton.hidden = !selectedLibrarySeason;
    applyButton.disabled = filterState.source === `season:${selectedLibrarySeason}`;
    applyButton.textContent = applyButton.disabled ? '已设为当前曲库' : '设为当前曲库';
    if (!publishedSeasons.length) {
        startButton.disabled = true;
        tabs.innerHTML = '';
        $('librarySeasonSummary').textContent = '暂无已发布的季度曲库';
        $('librarySeasonAnime').innerHTML = '';
        return;
    }
    if (selectedLibrarySeason) selectedLibraryYear = selectedLibrarySeason.slice(0, 4);
    if (selectedLibraryYear && Number(selectedLibraryYear) <= 2010) selectedLibraryYear = 'early';
    startButton.disabled = !selectedLibrarySeason && selectedLibraryYear !== 'early';
    startButton.textContent = selectedLibrarySeason ? '用这个季度开始猜番剧' : selectedLibraryYear === 'early' ? '用早期番剧开始猜番剧' : '选择季度后开始猜番剧';
    const years = [...new Set(publishedSeasons.map(key => key.slice(0, 4)))].filter(year => Number(year) > 2010);
    const yearOptions = [null, ...years, ...(publishedSeasons.some(key => Number(key.slice(0, 4)) <= 2010) ? ['early'] : [])];
    tabs.innerHTML = `<div class="library-season-row"><span class="library-season-label">年份</span><div class="library-year-options" role="group" aria-label="选择年份">${yearOptions.map(year => `<button type="button" class="library-season-tab${year === selectedLibraryYear ? ' active' : ''}" aria-pressed="${year === selectedLibraryYear}" data-action="selectLibraryYear" data-value="${year || ''}">${year === 'early' ? '2010 年及以前' : year ? `${year} 年` : '全部年份'}</button>`).join('')}</div></div>` +
        (selectedLibraryYear && selectedLibraryYear !== 'early' ? `<div class="library-season-row"><span class="library-season-label">季度</span><div class="library-quarter-options" role="group" aria-label="选择季度"><button type="button" class="library-season-tab${!selectedLibrarySeason ? ' active' : ''}" aria-pressed="${!selectedLibrarySeason}" data-action="selectLibrarySeason" data-value="">全年</button>${['01', '04', '07', '10'].map(month => {
            const key = `${selectedLibraryYear}-${month}`;
            const available = !!QUARTER_CATALOG[key]?.length;
            return `<button type="button" class="library-season-tab${key === selectedLibrarySeason ? ' active' : ''}" aria-pressed="${key === selectedLibrarySeason}" data-action="selectLibrarySeason" data-value="${key}" ${available ? '' : 'disabled'}>${month} 月</button>`;
        }).join('')}</div></div>` : '');
    const seasons = selectedLibrarySeason ? [selectedLibrarySeason] : publishedSeasons.filter(key => !selectedLibraryYear ||
        (selectedLibraryYear === 'early' ? Number(key.slice(0, 4)) <= 2010 : key.startsWith(`${selectedLibraryYear}-`)));
    const songs = seasons.flatMap(key => QUARTER_CATALOG[key]);
    const rankedBangumiIds = HISTORICAL_ANIME_RANKS[selectedLibraryYear];
    const groups = sortAnimeByHeat(groupLibrarySongs(songs, animeKey), rankedBangumiIds);
    const query = $('libraryCatalogSearch').value.trim();
    const matches = new Set(searchLibraryTracks(songs, query).map(animeKey));
    const visibleGroups = groups.filter(anime => matches.has(anime.key));
    const played = songs.filter(song => audioChecks.some(entry => entry.key === trackKey(song) && entry.status === 'played')).length;
    const failed = songs.filter(song => audioChecks.some(entry => entry.key === trackKey(song) && entry.status === 'failed')).length;
    const eligible = uniqueChallengePool(filterWatchedSongs(songs.filter(song => !filterState.types.size || filterState.types.has(song.type)), watchedAnimeKeys, filterState.watchedOnly)).length;
    $('librarySeasonSummary').textContent = `${selectedLibrarySeason ? seasonLabel(selectedLibrarySeason) : selectedLibraryYear === 'early' ? '2010 年及以前' : selectedLibraryYear ? `${selectedLibraryYear} 年` : '全部年份'} · ${groups.length} 部番剧 · ${songs.length} 首歌曲 · ${songs.filter(song => song.type === 'OP').length} 首 OP · ${songs.filter(song => song.type === 'ED').length} 首 ED${songs.some(song => song.type === 'IN') ? ` · ${songs.filter(song => song.type === 'IN').length} 首 IN` : ''}${rankedBangumiIds?.length ? ' · 按 Bangumi 热度排序' : ''} · 当前筛选可出 ${eligible} 题${query ? ` · 搜索找到 ${visibleGroups.length} 部` : ''} · 本机上次可播 ${played} 首 / 失败 ${failed} 首`;
    renderLibraryCoverGrid('librarySeasonAnime', visibleGroups, 'season', '这个季度范围内没有匹配的曲目');
}

function getBangumiSongs() {
    return getCustomSongs().filter(isBangumiSong);
}
function isBangumiSong(song) {
    return song.origin === 'bangumi' || song._importScore !== undefined;
}
function renderBangumiLibrary() {
    const songs = getBangumiSongs();
    const query = $('libraryCatalogSearch').value.trim();
    const groups = groupLibrarySongs(songs, animeKey);
    const matches = new Set(searchLibraryTracks(songs, query).map(animeKey));
    const visible = groups.filter(group => matches.has(group.key));
    const eligible = filterWatchedSongs(songs.filter(song => !filterState.types.size || filterState.types.has(song.type)), watchedAnimeKeys, filterState.watchedOnly);
    $('libraryBangumiSummary').textContent = `${groups.length} 部番剧 · ${songs.length} 首歌曲 · 当前类型和追番筛选可出 ${uniqueChallengePool(eligible).length} 题${query ? ` · 搜索找到 ${visible.length} 部` : ''}`;
    document.querySelector('[data-action="startBangumiSongs"]').disabled = eligible.length === 0;
    renderLibraryCoverGrid('libraryBangumiAnime', visible, 'bangumi', songs.length ? '没有找到匹配的 Bangumi 导入歌曲' : '还没有导入歌曲。点击「继续导入」添加 Bangumi 目录。');
}
function startBangumiSongs() {
    const songs = filterWatchedSongs(getBangumiSongs().filter(song => !filterState.types.size || filterState.types.has(song.type)), watchedAnimeKeys, filterState.watchedOnly);
    if (!songs.length) { notify('当前筛选下没有 Bangumi 导入歌曲'); return; }
    startMode('anime', songs, 'Bangumi 导入');
}

function renderWatchLibrary() {
    const query = ($('libraryAnimeSearch').value || '').normalize('NFKC').trim().toLowerCase();
    const catalog = groupLibrarySongs(getAllSongs(), animeKey).sort((a, b) => {
        const watchedDifference = Number(watchedAnimeKeys.includes(b.key)) - Number(watchedAnimeKeys.includes(a.key));
        return watchedDifference || a.title.localeCompare(b.title, 'zh-CN');
    });
    const matches = catalog.filter(anime => !query || `${anime.title} ${anime.originalTitle}`.normalize('NFKC').toLowerCase().includes(query));
    $('libraryWatchSummary').textContent = `已追 ${watchedAnimeKeys.length} 部 · 找到 ${matches.length} 部番剧`;
    renderLibraryCoverGrid('libraryWatchResults', matches, 'watch', '没有找到对应番剧，试试原名或更短的关键词');
}

function renderFeedbackLibrary() {
    const reasonNames = { unplayable: '无法播放', 'wrong-match': '音频匹配错误', metadata: '曲目信息错误' };
    $('libraryFeedbackList').innerHTML = songFeedback.length ? songFeedback.map((entry, index) => `
        <article class="library-record-card"><div class="library-record-head"><div><div class="library-record-title">${escapeHTML(entry.title || '')} · ${escapeHTML(entry.anime || '')}</div><div class="library-record-meta">${reasonNames[entry.reason] || '其他问题'}${entry.note ? ' · ' + escapeHTML(entry.note) : ''}</div></div><button type="button" class="library-mini-btn" data-action="removeFeedback" data-value="${index}">删除</button></div></article>`).join('') : '<div class="library-empty">还没有保存过反馈</div>';
    const failed = audioChecks.filter(entry => entry.status === 'failed').slice(0, 20);
    $('libraryFailedTracks').innerHTML = failed.length ? failed.map(entry => `
        <article class="library-record-card"><div class="library-record-head"><div><div class="library-record-title">${escapeHTML(entry.title || '')}</div><div class="library-record-meta">${escapeHTML(entry.anime || '')} · ${escapeHTML(entry.source ? sourceLabel(entry.source) : '音源搜索')} · ${escapeHTML(new Date(entry.at).toLocaleString('zh-CN'))}${entry.reason ? '<br>' + escapeHTML(entry.reason) : ''}</div></div><button type="button" class="library-mini-btn" data-action="reportSong" data-song-key="${escapeHTML(entry.key)}">反馈</button></div></article>`).join('') : '<div class="library-empty">暂无本机播放失败记录</div>';
    document.querySelector('[data-action="copyFeedback"]').disabled = songFeedback.length === 0;
    document.querySelector('[data-action="exportFeedback"]').disabled = songFeedback.length === 0;
}

function renderLibrary() {
    const inCatalog = CATALOG_LIBRARY_TABS.includes(selectedLibraryTab);
    $('libraryCatalogTabs').classList.toggle('hidden', !inCatalog);
    document.querySelectorAll('.library-main-tabs button, .library-section-links button').forEach(tab => {
        const active = tab.dataset.value === 'all' ? inCatalog : tab.dataset.value === selectedLibraryTab;
        tab.classList.toggle('active', active);
        tab.setAttribute('aria-pressed', String(active));
    });
    for (const name of ['current', ...CATALOG_LIBRARY_TABS, 'watch', 'feedback']) {
        $(`library${name[0].toUpperCase() + name.slice(1)}Panel`).classList.toggle('hidden', name !== selectedLibraryTab);
    }
    if (selectedLibraryTab === 'current') renderCurrentLibrary();
    if (selectedLibraryTab === 'catalog') renderCatalogLibrary();
    if (selectedLibraryTab === 'season') renderSeasonLibrary();
    if (selectedLibraryTab === 'bangumi') renderBangumiLibrary();
    if (selectedLibraryTab === 'watch') renderWatchLibrary();
    if (selectedLibraryTab === 'feedback') renderFeedbackLibrary();
    updateLibraryPreviewUI();
}

function toggleWatchedAnime(key) {
    watchedAnimeKeys = watchedAnimeKeys.includes(key) ? watchedAnimeKeys.filter(value => value !== key) : [...watchedAnimeKeys, key];
    savePersonalList(PERSONAL_KEYS.watched, watchedAnimeKeys);
    updateFilterCount();
    renderLibrary();
}
function startSelectedSeason() {
    if (!selectedLibrarySeason && selectedLibraryYear === 'early') {
        const songs = publishedSeasons.filter(key => Number(key.slice(0, 4)) <= 2010).flatMap(key => QUARTER_CATALOG[key]);
        const filtered = filterWatchedSongs(songs.filter(song => !filterState.types.size || filterState.types.has(song.type)), watchedAnimeKeys, filterState.watchedOnly);
        startMode('anime', filtered, '2010 年及以前');
        return;
    }
    if (!selectedLibrarySeason) return;
    setSourceFilter(`season:${selectedLibrarySeason}`);
    startMode('anime');
}
let feedbackReturnFocus = null;
let feedbackPlayback = null;
function openSongFeedback(song) {
    if (!song) { notify('这首歌已不在当前曲库中'); return; }
    feedbackTargetSong = song;
    const inPreview = !$('v-library').classList.contains('hidden');
    const activeSong = inPreview ? libraryPreviewSong : gameState.isLocked && gameState.currentSong;
    feedbackPlayback = activeSong && trackKey(activeSong) === trackKey(song) ? {
        inPreview, result: inPreview ? libraryPreviewResult : gameState.lastAudioResult
    } : null;
    feedbackReturnFocus = document.activeElement;
    $('feedbackSongLabel').textContent = `${animeLabel(song)} · ${song.titleCN || song.title}`;
    $('feedbackReason').value = audioChecks.some(entry => entry.key === trackKey(song) && entry.status === 'failed') ? 'unplayable' : 'wrong-match';
    $('feedbackNote').value = '';
    $('feedbackModal').classList.add('show');
    $('feedbackModal').removeAttribute('inert');
    $('feedbackModal').setAttribute('aria-hidden', 'false');
    $('feedbackReason').focus();
}
function closeSongFeedback() {
    $('feedbackModal').classList.remove('show');
    $('feedbackModal').setAttribute('aria-hidden', 'true');
    $('feedbackModal').setAttribute('inert', '');
    feedbackTargetSong = null;
    feedbackPlayback = null;
    feedbackReturnFocus?.focus();
    feedbackReturnFocus = null;
}
function saveSongFeedback() {
    if (!feedbackTargetSong) return;
    const reason = $('feedbackReason').value, note = $('feedbackNote').value;
    if (reason === 'wrong-match' && feedbackPlayback?.result) {
        const { inPreview, result } = feedbackPlayback;
        const activeSong = inPreview ? libraryPreviewSong : gameState.currentSong;
        if (activeSong && trackKey(activeSong) === trackKey(feedbackTargetSong) &&
            result === (inPreview ? libraryPreviewResult : gameState.lastAudioResult) &&
            !isRejectedAudio(activeSong, result) && !(inPreview && libraryPreviewRecovering)) {
            closeSongFeedback();
            replaceWrongAudio(inPreview, note);
            return;
        }
    }
    songFeedback = putFeedback(songFeedback, feedbackTargetSong, reason, note);
    savePersonalList(PERSONAL_KEYS.feedback, songFeedback);
    closeSongFeedback();
    if (!$('v-library').classList.contains('hidden')) renderLibrary();
    notify('反馈已保存在本机，可在「我的曲库」复制或导出');
}
async function replaceWrongAudio(inPreview, note = '') {
    const song = inPreview ? libraryPreviewSong : gameState.currentSong;
    const failed = inPreview ? libraryPreviewResult : gameState.lastAudioResult;
    if (!song || !failed || (inPreview ? libraryPreviewRecovering : !gameState.isLocked)) return;
    const key = rejectionKey(song, failed);
    if (!key || rejectedAudio.has(key)) return;
    rejectedAudio.add(key);
    savePersonalList('rejected_audio_v1', [...rejectedAudio]);
    songFeedback = putFeedback(songFeedback, song, 'wrong-match', note || sourceLabel(failed.source));
    savePersonalList(PERSONAL_KEYS.feedback, songFeedback);
    forgetResolvedAudio(song);
    if (inPreview) return recoverLibraryPreviewAudio('音源不对', true);

    const generation = ++gameState.fetchGeneration;
    const button = $('rejectAnswerAudio');
    button.disabled = true;
    clearQuizMediaTimeout();
    stopQuizYT();
    audio.pause();
    gameState.isPlaying = false;
    gameState.lastAudioResult = null;
    $('visualizer').classList.add('hidden');
    $('playIcon').innerHTML = '<path d="M8 5v14l11-7z"/>';
    setQuizMediaState('switching', '正在为本题更换音源…');
    try {
        const result = await fetchAudioInner(song.title, song.artist, song.anime, `${song.title}|${song.anime}`,
            new Set(), song.type, audioSourcePref, { yt: new Set(), bili: new Set() }, null, song, failed.alternatives || []);
        if (generation !== gameState.fetchGeneration) return;
        if (!result) {
            setQuizMediaState('failed', '这首歌暂无其他匹配音源，可继续下一题');
            return;
        }
        if (result.source === 'youtube') await ensureYouTubeAPI();
        if (generation !== gameState.fetchGeneration) return;
        gameState.lastAudioResult = result;
        rememberResolvedAudio(song, result);
        quizYT.active = result.source === 'youtube';
        quizYT.videoId = result.ytVideoId || null;
        if (!quizYT.active) audio.src = result.url;
        button.disabled = false;
        setQuizMediaState('ready', `已更换 · ${sourceLabel(result.source)}`);
        togglePlay();
    } catch {
        if (generation === gameState.fetchGeneration) setQuizMediaState('failed', '备用音源暂不可用，可继续下一题');
    }
}

async function copySongFeedback() {
    if (!songFeedback.length) return;
    const text = songFeedback.map(entry => `${entry.anime} · ${entry.title} (${entry.type})｜${entry.reason}｜${entry.note || '无补充'}`).join('\n');
    try { await navigator.clipboard.writeText(text); notify('反馈已复制，可以发给维护者'); }
    catch { notify('复制失败，请使用导出 JSON'); }
}
function exportSongFeedback() {
    if (!songFeedback.length) return;
    const blob = new Blob([JSON.stringify(songFeedback, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'anime-song-feedback.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function initAudioSourceFilter() {
    const options = [
        { label: '智选三源 · 推荐', value: 'smart' },
        { label: 'iTunes + YouTube', value: 'itunes-youtube' },
        { label: '仅B站', value: 'bilibili-only' },
    ];
    const container = $('audioSourceChips');
    if (!container) return;

    const proxyGroup = $('biliProxyGroup');
    const proxyInput = $('biliProxyInput');
    if (proxyInput) {
        proxyInput.value = window.BILI_WORKER_URL;
    }
    // Show proxy input only when B站 mode is active
    if (proxyGroup) {
        proxyGroup.style.display = audioSourcePref === 'itunes-youtube' ? 'none' : '';
    }

    if ($('biliProxySave')) {
        $('biliProxySave').addEventListener('click', () => {
            const val = normalizeLocalProxyUrl(proxyInput?.value?.trim() || '');
            if (val) {
                window.BILI_WORKER_URL = val;
                proxyInput.value = val;
                try { localStorage.setItem('bili_proxy_url_v1', val); } catch {}
                notify('代理地址已更新');
            } else {
                window.BILI_WORKER_URL = BILI_WORKER_URL_DEFAULT;
                try { localStorage.removeItem('bili_proxy_url_v1'); } catch {}
                proxyInput.value = BILI_WORKER_URL_DEFAULT;
                notify('已恢复线上代理');
            }
            bilibiliCache.clear();
            bilibiliAudioCache.clear();
            resolvedAudioCache.clear();
            gameState.audioPrefetch?.cancel(true);
            stopLibraryPreview();
        });
    }

    function ensureBiliPreconnect() {
        const id = 'bili-preconnect';
        if (document.getElementById(id)) return;
        const link = document.createElement('link');
        link.id = id;
        link.rel = 'preconnect';
        link.href = window.BILI_WORKER_URL;
        link.crossOrigin = 'anonymous';
        document.head.appendChild(link);
        // Also preconnect to B站 CDN
        const link2 = document.createElement('link');
        link2.id = 'bili-cdn-preconnect';
        link2.rel = 'preconnect';
        link2.href = 'https://upos-sz-mirrorcos.bilivideo.com';
        link2.crossOrigin = 'anonymous';
        document.head.appendChild(link2);
    }

    options.forEach(opt => {
        const btn = document.createElement('button');
        btn.className = 'settings-chip' + (opt.value === audioSourcePref ? ' active' : '');
        btn.textContent = opt.label;
        btn.addEventListener('click', () => {
            container.querySelectorAll('.settings-chip').forEach(c => c.classList.remove('active'));
            btn.classList.add('active');
            saveAudioSourcePref(opt.value);
            stopLibraryPreview();
            if (proxyGroup) {
                proxyGroup.style.display = opt.value === 'itunes-youtube' ? 'none' : '';
            }
            if (opt.value === 'smart' || opt.value === 'bilibili-only') {
                ensureBiliPreconnect();
            }
        });
        container.appendChild(btn);
    });

    if (audioSourcePref === 'smart' || audioSourcePref === 'bilibili-only') {
        ensureBiliPreconnect();
    }
}

// =====================================================================
// Settings Modal
// =====================================================================
let settingsReturnFocus = null;
function openSettings() {
    $('settingsSourceHost').appendChild($('sourceControls'));
    // 打开设置时把当前生效的代理地址同步到输入框（自动探测可能已切换）
    const proxyInput = $('biliProxyInput');
    let hasSavedProxy = false;
    try { hasSavedProxy = !!localStorage.getItem('bili_proxy_url_v1'); } catch {}
    if (proxyInput && !hasSavedProxy) {
        proxyInput.value = window.BILI_WORKER_URL || 'http://127.0.0.1:8765';
    }
    settingsReturnFocus = document.activeElement;
    $('settingsModal').classList.add('show');
    $('settingsModal').querySelector('.card-modal-close')?.focus();
}
function closeSettings() {
    $('librarySourceHost').appendChild($('sourceControls'));
    $('settingsModal').classList.remove('show');
    settingsReturnFocus?.focus();
    settingsReturnFocus = null;
}

// =====================================================================
// Question Count Selector
// =====================================================================
function initQuestionCount() {
    const container = $('qcountChips');
    const options = [10, 20, 30];
    options.forEach((n, i) => {
        const btn = document.createElement('button');
        btn.className = 'settings-chip' + (gameState.questionCount === n ? ' active' : '');
        btn.textContent = n + '题';
        btn.addEventListener('click', () => {
            container.querySelectorAll('.settings-chip').forEach(c => c.classList.remove('active'));
            btn.classList.add('active');
            gameState.questionCount = n;
            saveGameSettings();
        });
        container.appendChild(btn);
    });
}

// =====================================================================
// Keyboard Shortcuts
// =====================================================================
document.addEventListener('keydown', (e) => {
    const gameVisible = !$('v-game').classList.contains('hidden');
    const detailOpen = $('animeDetailModal').classList.contains('show');
    const settingsOpen = $('settingsModal').classList.contains('show');
    const endOpen = $('endModal').classList.contains('show');

    // Escape to close modals
    if (e.key === 'Escape') {
        if ($('feedbackModal').classList.contains('show')) { closeSongFeedback(); return; }
        if ($('bangumiModal').classList.contains('show')) { closeBangumiPanel(); return; }
        if (settingsOpen) { closeSettings(); return; }
        if (detailOpen) { closeDetailModal(); return; }
        if (endOpen) { $('endModal').classList.remove('show'); showView('menu'); return; }
        if (!$('v-recap').classList.contains('hidden')) { backToResult(); return; }
    }
    if (endOpen) return;

    // Don't intercept gameplay shortcuts when the user is typing.
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    // Space bar: toggle YouTube full player when detail modal is open
    if (e.key === ' ' && detailOpen && !settingsOpen) {
        e.preventDefault();
        toggleFullPlay();
        return;
    }

    // Arrow keys for question navigation when detail modal is open
    if (detailOpen && !settingsOpen) {
        if (e.key === 'ArrowLeft') { prevQuestion(); return; }
        if (e.key === 'ArrowRight') { nextQuestion(); return; }
    }

    // 1-4 keys for answer selection during gameplay
    if (gameVisible && !gameState.isLocked && !detailOpen && !settingsOpen) {
        const key = parseInt(e.key);
        if (key >= 1 && key <= 4) {
            const btns = document.querySelectorAll('.opt-btn');
            if (btns[key - 1]) btns[key - 1].click();
        }
        if (e.key === ' ' || e.code === 'Space') {
            e.preventDefault();
            if (!$('playBtn').disabled) togglePlay();
        }
    }
});

// =====================================================================
// Event Delegation
// =====================================================================

// Backdrop click to close modals
document.addEventListener('click', (e) => {
    if (e.target.id === 'animeDetailModal') { closeDetailModal(); return; }
    if (e.target.id === 'settingsModal') { closeSettings(); return; }
    if (e.target.id === 'feedbackModal') { closeSongFeedback(); return; }
    if (e.target.id === 'endModal') { $('endModal').classList.remove('show'); showView('menu'); return; }
});

// Ripple effect listener (separate from main click handler)
document.addEventListener('click', (e) => {
    const btn = e.target.closest('.btn, .opt-btn, .play-btn, .settings-chip');
    if (btn) createRipple(e);
});

document.addEventListener('click', (e) => {
    // Custom song deletion (event delegation with confirmation)
    const delBtn = e.target.closest('[data-del-custom]');
    if (delBtn) {
        const index = parseInt(delBtn.dataset.delCustom);
        if (!isNaN(index)) removeCustomSong(index);
        return;
    }

    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    const value = actionEl.dataset.value;
    switch (action) {
        case 'applyPreset': applyLibraryPreset(value); break;
        case 'rankLibrary': editRankedLibrary(value === 'pk'); break;
        case 'showLibrary':
            if (value === 'change') { editRankedLibrary(); break; }
            $('librarySourceEditor').open = false;
            selectedLibraryTab = value === 'catalog' ? 'catalog' : 'current';
            if (selectedLibraryTab === 'catalog') selectedLibrarySeason = null;
            showView('library');
            break;
        case 'showSeasonLibrary':
            selectedLibraryTab = 'season';
            selectedLibrarySeason = homeGallerySeason;
            $('libraryCatalogSearch').value = value || '';
            CATALOG_LIBRARY_TABS.forEach(tab => { libraryPages[tab] = 0; });
            showView('library');
            break;
        case 'shiftHomeHero': shiftHomeAnime('hero', Number(value)); break;
        case 'shiftHomeGallery': shiftHomeAnime('gallery', Number(value)); break;
        case 'libraryTab':
            selectedLibraryTab = value === 'all' ? 'catalog' : value;
            if (!['watch', 'feedback'].includes(selectedLibraryTab)) $('libraryTools').open = false;
            renderLibrary();
            break;
        case 'libraryPage': {
            const [tab, pageText] = String(value || '').split(':');
            const page = Number(pageText);
            if (tab === selectedLibraryTab && Number.isInteger(page) && page >= 0) {
                libraryPages[tab] = page;
                renderLibrary();
                $(`library${tab[0].toUpperCase() + tab.slice(1)}Panel`).scrollIntoView({ block: 'start' });
            }
            break;
        }
        case 'selectLibrarySeason':
            selectedLibrarySeason = publishedSeasons.includes(value) ? value : null;
            libraryPages.season = 0;
            renderLibrary();
            break;
        case 'selectLibraryYear':
            selectedLibraryYear = value === 'early' ? 'early' : publishedSeasons.some(key => key.startsWith(`${value}-`)) ? value : null;
            selectedLibrarySeason = null;
            libraryPages.season = 0;
            renderLibrary();
            break;
        case 'startBangumiSongs': startBangumiSongs(); break;
        case 'openBangumi': openBangumiPanel(actionEl); break;
        case 'toggleWatchedAnime': toggleWatchedAnime(value); break;
        case 'applyBrowsedSeason':
            if (publishedSeasons.includes(selectedLibrarySeason)) {
                setSourceFilter(`season:${selectedLibrarySeason}`);
                notify(`已切换到${seasonLabel(selectedLibrarySeason)}`);
            }
            break;
        case 'startSelectedSeason': startSelectedSeason(); break;
        case 'setMixQuarters':
            filterState.mix.seasons = value === 'all' ? [...publishedSeasons] : [];
            try { localStorage.setItem(SOURCE_MIX_KEY, JSON.stringify(filterState.mix)); } catch {}
            renderSourceFilter();
            updateFilterCount();
            break;
        case 'clearLegacyMix':
            filterState.mix.legacy = false;
            try { localStorage.setItem(SOURCE_MIX_KEY, JSON.stringify(filterState.mix)); } catch {}
            renderSourceFilter();
            updateFilterCount();
            break;
        case 'reportSong': openSongFeedback(findCatalogSong(actionEl.dataset.songKey)); break;
        case 'previewSong': playLibraryPreview(findCatalogSong(actionEl.dataset.songKey)); break;
        case 'replacePreviewAudio': replaceWrongAudio(true); break;
        case 'replaceAnswerAudio': replaceWrongAudio(false); break;
        case 'reportCurrentSong': openSongFeedback(gameState.currentSong); break;
        case 'closeFeedback': closeSongFeedback(); break;
        case 'saveFeedback': saveSongFeedback(); break;
        case 'removeFeedback':
            if (confirm('删除这条本机反馈吗？')) {
                songFeedback.splice(Number(value), 1);
                savePersonalList(PERSONAL_KEYS.feedback, songFeedback);
                renderLibrary();
            }
            break;
        case 'copyFeedback': copySongFeedback(); break;
        case 'exportFeedback': exportSongFeedback(); break;
        case 'exportPersonalData': exportPersonalData(); break;
        case 'choosePersonalBackup': $('personalBackupFile').click(); break;
        case 'confirmPersonalRestore': confirmPersonalRestore(); break;
        case 'cancelPersonalRestore':
            pendingPersonalBackup = null;
            $('personalBackupActions').classList.add('hidden');
            $('personalBackupStatus').textContent = '已取消恢复，本机数据未改变。';
            break;
        case 'selectHomeMode': {
            const labels = { anime: '猜番剧', song: '猜歌名', artist: '猜歌手', mixed: '混合' };
            if (!Object.hasOwn(labels, value)) break;
            $('homeModeOptions').querySelectorAll('button').forEach(button => {
                button.setAttribute('aria-pressed', String(button.dataset.value === value));
            });
            $('homeStartButton').dataset.value = value;
            $('homeStartButton').setAttribute('aria-label', `开始挑战：${labels[value]}`);
            break;
        }
        case 'startMode': startMode(value); break;
        case 'showView': showView(value); break;
        case 'pkCreate': pkCreate(); break;
        case 'pkJoin': pkJoin(); break;
        case 'pkShare': pkShare(); break;
        case 'pkStart': pkStart(); break;
        case 'togglePlay': togglePlay(); break;
        case 'skipQuestionAudio':
            if (!$('skipAudioBtn').hidden) skipUnplayableQuestion('已换歌', false);
            break;
        case 'retryQuestionAudio': retryQuestionAudio(); break;
        case 'showRecap': openRecap(); break;
        case 'backToResult': backToResult(); break;
        case 'restartGame': restartGame(); break;
        case 'clearRecords': clearRecords(); break;
        case 'goHome': $('endModal').classList.remove('show'); showView('menu'); break;
        case 'openSettings': openSettings(); break;
        case 'closeSettings': closeSettings(); break;
        case 'closeDetail': closeDetailModal(); break;
        case 'showAnimeDetail': {
            if (gameState.currentSong) showAnimeDetail(gameState.currentSong);
            break;
        }
        case 'nextQuestion': nextQuestion(); break;
        case 'prevQuestion': prevQuestion(); break;
        case 'toggleFullPlay': toggleFullPlay(); break;
        case 'importBangumi': {
            const input = $('bangumiIndexInput');
            const id = parseIndexId(input?.value);
            if (!id) { $('importStatus').textContent = '请输入目录号或 Bangumi 目录链接。'; return; }
            const importBtn = e.target.closest('[data-action="importBangumi"]');
            if (importBtn) { importBtn.disabled = true; importBtn.textContent = '导入中...'; }
            if (input) input.disabled = true;
            importFromBangumi(id).finally(() => {
                if (importBtn) { importBtn.disabled = false; importBtn.textContent = '导入'; }
                if (input) input.disabled = false;
            });
            break;
        }
        case 'exportCustom': exportCustomSongs(); break;
        case 'importCustom': $('importFileInput')?.click(); break;
        case 'clearCustom': {
            if (getCustomSongs().length === 0) { notify('喵~ 还没有自定义歌曲呢'); return; }
            if (!confirm('主人确定要清空所有自定义歌曲喵？人家会心疼的...')) return;
            setCustomSongs([]);
            notify('已清空自定义曲库啦喵~');
            break;
        }
    }
});

// Handle file input for importing custom songs
document.addEventListener('change', (e) => {
    if (e.target.id === 'importFileInput' && e.target.files[0]) {
        importCustomSongsFile(e.target.files[0]);
        e.target.value = '';
    }
    if (e.target.id === 'personalBackupFile' && e.target.files[0]) {
        readPersonalBackupFile(e.target.files[0]);
        e.target.value = '';
    }
});

// =====================================================================
// Init
// =====================================================================
gameState.audioPrefetch = createAudioPrefetch((song, signal) =>
    fetchAudio(song.title, song.artist, song.anime, song.type, signal, song), 0, primeNextPlayer);
window.addEventListener('pagehide', () => gameState.audioPrefetch.cancel(true));
const homeGallerySeason = Object.keys(SEASONAL_POOLS).sort().reverse()[0] || '2026-07';
const homeAnimePool = [...new Map((SEASONAL_POOLS[homeGallerySeason] || []).map(song => [song.anilistId, song])).values()]
    .filter(song => SEASONAL_COVERS[song.anilistId]);
let homeHeroPool = [];
const HOME_GALLERY_SIZE = 6;
const HOME_HERO_LAST_KEY = 'home_featured_anime_v1';
let homeHeroIndex = -1;
let homeHeroSignature = '';
let homeHeroGeneration = 0;
let homeGalleryPage = 0;

function randomHomeHeroIndex(pool, previousKey, random = Math.random) {
    if (!pool.length) return -1;
    const previous = pool.length > 1 ? pool.findIndex(anime => anime.key === previousKey) : -1;
    const index = Math.floor(random() * (pool.length - (previous >= 0 ? 1 : 0)));
    return previous >= 0 && index >= previous ? index + 1 : index;
}

function updateHomeHero(songs = uniqueChallengePool(getFilteredSongs()), randomize = false) {
    let previousKey = homeHeroPool[homeHeroIndex]?.key;
    if (!previousKey) {
        try { previousKey = sessionStorage.getItem(HOME_HERO_LAST_KEY); } catch {}
    }
    const next = groupLibrarySongs(songs, animeKey);
    const signature = next.map(anime => anime.key).join('|');
    const changed = signature !== homeHeroSignature;
    homeHeroPool = next;
    if (randomize || changed || homeHeroIndex < 0 || homeHeroIndex >= next.length) {
        homeHeroIndex = randomHomeHeroIndex(next, previousKey);
    }
    homeHeroSignature = signature;
    renderHomeHero();
}

function renderHomeHero() {
    const generation = ++homeHeroGeneration;
    const image = $('heroFeaturedCover');
    const placeholder = $('heroEmptyState');
    const anime = homeHeroPool[homeHeroIndex];
    image.onload = null;
    image.onerror = null;
    image.hidden = true;
    image.removeAttribute('src');
    placeholder.hidden = false;
    document.querySelectorAll('[data-action="shiftHomeHero"]').forEach(button => {
        button.disabled = homeHeroPool.length <= 1;
    });
    $('heroFeaturedCount').textContent = `${anime ? homeHeroIndex + 1 : 0} / ${homeHeroPool.length}`;
    $('heroFeaturedTitle').textContent = anime?.title || '当前筛选暂无番剧';
    const season = anime?.tracks.find(track => /^\d{4}-(01|04|07|10)$/.test(track.season || ''))?.season;
    $('heroFeaturedMeta').textContent = season ? `${season.slice(0, 4)} · ${Number(season.slice(5))} 月` : '';
    if (!anime) { placeholder.textContent = '先选一个曲库'; return; }
    try { sessionStorage.setItem(HOME_HERO_LAST_KEY, anime.key); } catch {}
    placeholder.textContent = '封面加载中…';
    const song = anime.tracks.find(track => staticAnimeCover(track)) || anime.song;
    const showCover = url => {
        if (generation !== homeHeroGeneration) return;
        if (!url) { placeholder.textContent = '暂无封面'; return; }
        const reveal = () => {
            if (generation !== homeHeroGeneration) return;
            image.hidden = false;
            placeholder.hidden = true;
        };
        image.onload = reveal;
        image.onerror = () => {
            if (generation !== homeHeroGeneration) return;
            image.hidden = true;
            placeholder.hidden = false;
            placeholder.textContent = '暂无封面';
            libraryCoverCache.delete(anime.key);
        };
        image.src = url;
        if (image.complete && image.naturalWidth) reveal();
    };
    const localCover = staticAnimeCover(song);
    if (localCover) showCover(localCover);
    else findLibraryCover(song).then(showCover).catch(() => showCover(''));
}

function renderHomeAnimeGallery() {
    const [year, month] = homeGallerySeason.split('-');
    $('homeAnimeSeasonLabel').textContent = `${year} · ${Number(month)} 月`;
    $('homeAnimeTitle').textContent = '当季新番';
    const pageCount = Math.ceil(homeAnimePool.length / HOME_GALLERY_SIZE);
    $('homeGalleryCount').textContent = `${pageCount ? homeGalleryPage + 1 : 0} / ${pageCount}`;
    document.querySelectorAll('[data-action="shiftHomeGallery"]').forEach(button => {
        button.disabled = pageCount <= 1;
    });
    const start = homeGalleryPage * HOME_GALLERY_SIZE;
    $('homeAnimePosters').innerHTML = homeAnimePool.slice(start, start + HOME_GALLERY_SIZE).map(song => {
        const name = escapeHTML(song.animeCN || song.anime);
        return `<button type="button" class="home-poster-card" data-action="showSeasonLibrary" data-value="${name}" aria-label="查看${name}的季度歌曲">
            <span class="home-poster-image"><img src="${SEASONAL_COVERS[song.anilistId]}" alt="" width="480" height="640" loading="lazy" decoding="async"></span>
            <strong>${name}</strong>
        </button>`;
    }).join('');
}
function shiftHomeAnime(group, delta) {
    if (!Number.isInteger(delta) || Math.abs(delta) !== 1) return;
    if (group === 'hero') {
        if (homeHeroPool.length < 2) return;
        homeHeroIndex = (homeHeroIndex + delta + homeHeroPool.length) % homeHeroPool.length;
        renderHomeHero();
    }
    else if (group === 'gallery') {
        if (!homeAnimePool.length) return;
        const pages = Math.ceil(homeAnimePool.length / HOME_GALLERY_SIZE);
        homeGalleryPage = (homeGalleryPage + delta + pages) % pages;
        renderHomeAnimeGallery();
    } else return;
}

$('inlineDetailHost').appendChild($('animeDetailModal'));
$('recapFilters').addEventListener('click', event => {
    const target = event.target.closest('[data-recap-filter]');
    if (!target || target.disabled) return;
    stopLibraryPreview();
    const filter = target.dataset.recapFilter;
    $('recapFilters').querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button === target)));
    $('recapList').querySelectorAll('li').forEach(row => { row.hidden = filter !== 'all' && row.dataset.result !== filter; });
});
renderHomeAnimeGallery();
initSakura();
initFilters();
initSourceFilter();
initAudioSourceFilter();
initQuestionCount();
const watchedOnlyFilter = $('watchedOnlyFilter');
watchedOnlyFilter.checked = filterState.watchedOnly;
watchedOnlyFilter.addEventListener('change', () => {
    filterState.watchedOnly = watchedOnlyFilter.checked;
    $('libraryOnlyWatched').checked = filterState.watchedOnly;
    try { localStorage.setItem('watched_only_v1', filterState.watchedOnly ? '1' : '0'); } catch {}
    updateFilterCount();
    if (!$('v-library').classList.contains('hidden')) renderLibrary();
});
$('libraryAnimeSearch').addEventListener('input', () => {
    libraryPages.watch = 0;
    if (selectedLibraryTab === 'watch') renderWatchLibrary();
});
$('libraryCatalogSearch').addEventListener('input', () => {
    CATALOG_LIBRARY_TABS.forEach(tab => { libraryPages[tab] = 0; });
    renderLibrary();
});
$('libraryCurrentSearch').addEventListener('input', () => { libraryPages.current = 0; renderCurrentLibrary(); });
$('libraryOnlyWatched').checked = filterState.watchedOnly;
$('libraryOnlyWatched').addEventListener('change', () => {
    $('watchedOnlyFilter').checked = $('libraryOnlyWatched').checked;
    $('watchedOnlyFilter').dispatchEvent(new Event('change'));
});
const libraryPreviewAudio = $('libraryPreviewAudio');
libraryPreviewAudio.addEventListener('playing', () => {
    if (!libraryPreviewSession.activeKey || !libraryPreviewSong || !libraryPreviewUrl) return;
    clearTimeout(libraryPreviewTimer);
    libraryPreviewState = 'playing';
    recordLocalAudioCheck(libraryPreviewSong, 'played', libraryPreviewSource);
    noteSourceSuccess(libraryPreviewSong, libraryPreviewSource);
    updateLibraryTrackStatus(libraryPreviewSong);
    updateLibraryPreviewUI();
});
libraryPreviewAudio.addEventListener('ended', () => {
    if (!libraryPreviewSession.activeKey) return;
    libraryPreviewState = 'ended';
    updateLibraryPreviewUI();
});
libraryPreviewAudio.addEventListener('error', () => {
    if (!libraryPreviewSession.activeKey || !libraryPreviewSong || !libraryPreviewUrl) return;
    recoverLibraryPreviewAudio('音频加载失败');
});
$('libraryVolRange').addEventListener('input', event => setPlayerVolume(event.target.value));
if (['127.0.0.1', 'localhost'].includes(location.hostname)) probeLocalProxy();
checkInvite();
updateCustomSongsUI();
if (personalTracks.all().length) personalTracks.ready.then(() => {
    updateFilterCount();
    if (!$('v-library').classList.contains('hidden')) renderLibrary();
});

// Return focus to whichever entry point opened the panel.
let bangumiReturnFocus = null;
// The site card animates with a transform and clips overflow. A fixed dialog
// inside it forms a lower stacking context than the settings dialog.
document.body.appendChild($('bangumiModal'));
function openBangumiPanel(trigger) {
    bangumiReturnFocus = trigger || $('bangumiToggle');
    if ($('settingsModal').classList.contains('show')) $('settingsModal').setAttribute('inert', '');
    $('bangumiModal').classList.add('show');
    if (window.matchMedia('(pointer: fine)').matches) $('bangumiIndexInput').focus();
    else $('bangumiClose').focus();
}
$('bangumiToggle').addEventListener('click', event => openBangumiPanel(event.currentTarget));
function closeBangumiPanel() {
    $('bangumiModal').classList.remove('show');
    $('settingsModal').removeAttribute('inert');
    bangumiReturnFocus?.focus();
    bangumiReturnFocus = null;
}
$('bangumiClose').addEventListener('click', closeBangumiPanel);

// Volume control
$('fpVolBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleVolumeSlider();
});
$('fpVolRange')?.addEventListener('input', (e) => {
    setPlayerVolume(e.target.value);
});
// Close volume slider on outside click
document.addEventListener('click', (e) => {
    if (!e.target.closest('.fp-vol-wrap')) {
        $('fpVolSlider')?.classList.remove('open');
    }
});
