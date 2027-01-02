// Queue keys are song objects from the current round. Taking a lookup transfers
// cancellation to the live question, without cancelling later entries.
export function createAudioPrefetch(resolve, delay = 0, changed = () => {}) {
    const pending = new Map();
    const taken = new Set();
    let limit = 1;
    let timer;

    function begin(task) {
        if (task.promise) return task.promise;
        const signal = task.controller.signal;
        task.promise = Promise.resolve().then(() => signal.aborted ? null : resolve(task.payload, signal))
            .catch(() => null).then(value => {
                if (signal.aborted) return null;
                task.done = true;
                task.value = value;
                task.at = Date.now();
                if (pending.get(task.key) === task) changed();
                return value;
            }).finally(() => {
                taken.delete(task);
                // Cancel outstanding losing searches once a result is selected.
                // The player owns a separate media connection.
                if (!signal.aborted) {
                    task.controller.abort();
                    pump();
                }
            });
        return task.promise;
    }

    function pump() {
        let free = limit;
        for (const task of pending.values()) if (task.promise && !task.done) free--;
        for (const task of pending.values()) {
            if (free <= 0) break;
            if (task.promise) continue;
            free--;
            begin(task);
        }
    }

    function plan(entries, concurrency = 1) {
        clearTimeout(timer);
        limit = concurrency;
        const keep = new Map();
        for (const [key, payload] of entries) {
            const task = pending.get(key);
            if (task && (!task.done || Date.now() - task.at < 120000)) keep.set(key, task);
            else keep.set(key, { key, payload, controller: new AbortController() });
        }
        for (const [key, task] of pending) if (keep.get(key) !== task) task.controller.abort();
        pending.clear();
        for (const [key, task] of keep) pending.set(key, task);
        if (pending.size) timer = setTimeout(pump, delay);
    }

    return {
        plan,
        schedule(key, payload) { plan([[key, payload]]); },
        peek(key) {
            const task = pending.get(key);
            return task?.done && Date.now() - task.at < 120000 ? task.value : undefined;
        },
        take(key, signal) {
            const task = pending.get(key);
            pending.delete(key);
            if (!task || (task.done && Date.now() - task.at >= 120000)) return null;
            if (task.done) return task.promise;
            taken.add(task);
            const abort = () => task.controller.abort();
            if (signal?.aborted) abort();
            else signal?.addEventListener('abort', abort, { once: true });
            return begin(task).finally(() => signal?.removeEventListener('abort', abort));
        },
        cancel(includeTaken = false) {
            plan([]);
            if (includeTaken) {
                for (const task of taken) task.controller.abort();
                taken.clear();
            }
            changed();
        }
    };
}

export function preparationBudget(connection, mobile) {
    if (connection?.saveData) return { depth: 0, concurrency: 0 };
    if (['slow-2g', '2g', '3g'].includes(connection?.effectiveType)) return { depth: 1, concurrency: 1 };
    return mobile ? { depth: 2, concurrency: 1 } : { depth: 3, concurrency: 2 };
}

// A slow song may yield one place, but cannot keep losing its turn. Never
// reorder a room's playlist or a question already presented to the player.
export function preparedIndex(state, i, usable) {
    const { mode, playlist, audioPrefetch: queue, deferred } = state;
    const current = playlist[i];
    if (!current || mode !== 'single' || !queue || !deferred || state.viewingHistory ||
        deferred.has(current) || usable(current, queue.peek(current))) return i;
    const next = playlist.findIndex((song, j) => j > i && usable(song, queue.peek(song)));
    return next < 0 ? i : next;
}

export function prioritizePrepared(state, usable) {
    const { playlist, questionIndex: i, deferred } = state;
    const next = preparedIndex(state, i, usable);
    if (next === i) return;
    deferred.add(playlist[i]);
    [playlist[i], playlist[next]] = [playlist[next], playlist[i]];
}
