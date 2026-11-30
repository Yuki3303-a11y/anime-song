import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchBangumiIndex, parseIndexId } from '../bangumi-index.mjs';

test('reads public Bangumi anime directly and advances by actual page length', async () => {
    const offsets = [];
    const subjects = await fetchBangumiIndex('75328', async url => {
        const page = new URL(url);
        assert.equal(page.origin, 'https://api.bgm.tv');
        assert.equal(page.pathname, '/v0/indices/75328/subjects');
        assert.equal(page.searchParams.get('type'), '2');
        const offset = Number(page.searchParams.get('offset'));
        offsets.push(offset);
        return Response.json({ total: 3, data: offset ? [{ id: 3, type: 2 }] : [{ id: 1, type: 2 }, { id: 2, type: 4 }] });
    });
    assert.deepEqual(offsets, [0, 2]);
    assert.deepEqual(subjects.map(x => x.id), [1, 3]);
});

test('keeps bundled 75323 working offline and falls back to the API if its file is missing', async () => {
    const data = await fetchBangumiIndex('75323', async url => {
        assert.equal(url, 'index_75323.json');
        return Response.json({ items: [{ id: 51, name: 'CLANNAD' }] });
    });
    assert.equal(data[0].id, 51);
    assert.deepEqual(await fetchBangumiIndex('75323', async url => String(url).startsWith('index_')
        ? new Response(null, { status: 404 }) : Response.json({ total: 0, data: [] })), []);
});

test('does not report partial imports on a broken second page', async () => {
    await assert.rejects(fetchBangumiIndex('22', async url => new URL(url).searchParams.get('offset') === '0'
        ? Response.json({ total: 2, data: [{ id: 1, type: 2 }] }) : new Response(null, { status: 429 })), /429|频繁/);
});

test('accepts numeric IDs and Bangumi index links only', () => {
    for (const input of ['75328', 'https://bgm.tv/index/75328', 'https://bangumi.tv/index/75328?cat=2', 'https://chii.in/index/75328/'])
        assert.equal(parseIndexId(input), '75328');
    for (const input of ['https://bgm.tv/subject/75328', 'https://other.test/index/75328', 'abc', '0'])
        assert.equal(parseIndexId(input), null);
});
