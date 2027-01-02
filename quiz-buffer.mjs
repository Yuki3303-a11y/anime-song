// The spare element never calls play(). Only the active quiz element owns
// playback controls and events. Embedded players keep their own lifecycle.
export function createQuizBuffer(create = () => new Audio()) {
    let spare;
    let entry;

    function clear() {
        entry = null;
        if (!spare?.getAttribute('src')) return;
        spare.pause();
        spare.removeAttribute('src');
        spare.load();
    }

    function prime(song, result, connection) {
        const { source, url } = result || {};
        const remote = source === 'itunes' || source === 'bilibili';
        // Reuse only the current player's resolved media. Ask the browser for
        // metadata on remote previews; never create a second embedded player.
        if (!url || (source !== 'local' && !remote) ||
            (remote && (!/^https?:\/\//i.test(url) || connection?.saveData ||
                ['slow-2g', '2g'].includes(connection?.effectiveType)))) {
            clear();
            return;
        }
        if (entry?.song === song && entry.url === url && entry.source === source) return;
        clear();
        spare ||= create();
        spare.preload = remote ? 'metadata' : 'auto';
        spare.crossOrigin = 'anonymous';
        entry = { song, url, source };
        spare.src = url;
    }

    function activate(current, song, result) {
        if (!entry || entry.song !== song || entry.source !== result.source || entry.url !== result.url || spare.error) {
            clear();
            return null;
        }
        const next = spare;
        next.preload = 'auto';
        current.pause();
        next.volume = current.volume;
        next.muted = current.muted;
        for (const event of ['oncanplay', 'onended', 'ontimeupdate', 'onerror', 'onstalled']) {
            next[event] = current[event];
            current[event] = null;
        }
        current.removeAttribute('id');
        next.id = 'audioEl';
        current.replaceWith(next);
        spare = current;
        clear();
        return next;
    }

    return { prime, activate, clear };
}
