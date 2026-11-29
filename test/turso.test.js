import test from 'node:test';
import assert from 'node:assert/strict';
import { createTursoClient, decodeCell, encodeArg, normalizeTursoUrl } from '../src/turso.js';

test('normalizeTursoUrl converts libsql:// to https:// and trims slashes', () => {
  assert.equal(normalizeTursoUrl('libsql://study-user.turso.io/'), 'https://study-user.turso.io');
  assert.equal(normalizeTursoUrl('https://study-user.turso.io///'), 'https://study-user.turso.io');
  assert.throws(() => normalizeTursoUrl('  '), /TURSO_DATABASE_URL/);
});

test('encodeArg and decodeCell preserve types including blobs', () => {
  assert.deepEqual(encodeArg(null), { type: 'null' });
  assert.deepEqual(encodeArg(42), { type: 'integer', value: '42' });
  assert.deepEqual(encodeArg(3.5), { type: 'float', value: 3.5 });
  assert.deepEqual(encodeArg(true), { type: 'integer', value: '1' });
  assert.deepEqual(encodeArg('abc'), { type: 'text', value: 'abc' });

  const buf = Buffer.from([1, 2, 3]);
  const encodedBlob = encodeArg(buf);
  assert.deepEqual(encodedBlob, { type: 'blob', base64: buf.toString('base64') });
  assert.deepEqual(decodeCell(encodedBlob), buf);
  assert.equal(decodeCell({ type: 'integer', value: '99' }), 99);
  assert.equal(decodeCell({ type: 'null' }), null);
});

test('createTursoClient executes queries and batches over /v2/pipeline', async () => {
  const requests = [];
  const fakeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    requests.push({ url, headers: init.headers, body });

    if (body.requests[0].type === 'batch') {
      return new Response(
        JSON.stringify({
          results: [
            {
              type: 'ok',
              response: {
                type: 'batch',
                result: {
                  step_results: [
                    { cols: [], rows: [], affected_row_count: 1, last_insert_rowid: null },
                    { cols: [], rows: [], affected_row_count: 1, last_insert_rowid: '7' },
                  ],
                  step_errors: [null, null],
                },
              },
            },
            { type: 'ok', response: { type: 'close' } },
          ],
        }),
        { status: 200 },
      );
    }

    return new Response(
      JSON.stringify({
        results: [
          {
            type: 'ok',
            response: {
              type: 'execute',
              result: {
                cols: [{ name: 'id' }, { name: 'image' }],
                rows: [[{ type: 'integer', value: '1' }, { type: 'blob', base64: 'AQID' }]],
                affected_row_count: 0,
                last_insert_rowid: null,
              },
            },
          },
          { type: 'ok', response: { type: 'close' } },
        ],
      }),
      { status: 200 },
    );
  };

  const client = createTursoClient({
    url: 'libsql://demo-org.turso.io',
    authToken: 'secret-token',
    fetchImpl: fakeFetch,
  });

  const row = await client.prepare('SELECT id, image FROM note_pages WHERE idx = ?').get(0);
  assert.equal(row.id, 1);
  assert.deepEqual(row.image, Buffer.from([1, 2, 3]));
  assert.equal(requests[0].url, 'https://demo-org.turso.io/v2/pipeline');
  assert.equal(requests[0].headers.Authorization, 'Bearer secret-token');

  const batchResults = await client.batch([
    { sql: 'DELETE FROM note_chunks WHERE note_id = ?', args: ['n1'] },
    { sql: 'INSERT INTO note_chunks (note_id, idx, text) VALUES (?, ?, ?)', args: ['n1', 0, 'hello'] },
  ]);
  assert.equal(batchResults.length, 2);
  assert.equal(batchResults[1].lastInsertRowid, 7);
});

test('createTursoClient surfaces database errors', async () => {
  const client = createTursoClient({
    url: 'https://demo-org.turso.io',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          results: [{ type: 'error', error: { message: 'no such table: missing' } }],
        }),
        { status: 200 },
      ),
  });

  await assert.rejects(client.prepare('SELECT * FROM missing').all(), /no such table: missing/);
});
