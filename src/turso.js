/**
 * Minimal zero-dependency Turso / libSQL HTTP client using the Hrana v2
 * `/v2/pipeline` endpoint over Node's built-in `fetch`.
 */

export function normalizeTursoUrl(url) {
  const raw = String(url ?? '').trim();
  if (!raw) throw new Error('TURSO_DATABASE_URL is empty.');
  return raw.replace(/^libsql:\/\//i, 'https://').replace(/\/+$/, '');
}

export function encodeArg(value) {
  if (value === null || value === undefined) return { type: 'null' };
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return { type: 'blob', base64: Buffer.from(value).toString('base64') };
  }
  if (typeof value === 'bigint') return { type: 'integer', value: value.toString() };
  if (typeof value === 'boolean') return { type: 'integer', value: value ? '1' : '0' };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { type: 'null' };
    return Number.isInteger(value)
      ? { type: 'integer', value: String(value) }
      : { type: 'float', value };
  }
  return { type: 'text', value: String(value) };
}

export function decodeCell(cell) {
  if (!cell || cell.type === 'null') return null;
  if (cell.type === 'integer' || cell.type === 'float') return Number(cell.value);
  if (cell.type === 'blob') return Buffer.from(cell.base64, 'base64');
  return cell.value ?? null;
}

function mapRows(result) {
  const cols = (result?.cols ?? []).map((c) => c.name);
  return (result?.rows ?? []).map((row) => {
    const obj = {};
    for (let i = 0; i < cols.length; i += 1) {
      obj[cols[i]] = decodeCell(row[i]);
    }
    return obj;
  });
}

function formatExecResult(result) {
  return {
    rows: mapRows(result),
    changes: Number(result?.affected_row_count ?? 0),
    lastInsertRowid:
      result?.last_insert_rowid != null ? Number(result.last_insert_rowid) : null,
  };
}

export function createTursoClient({ url, authToken = '', fetchImpl = fetch } = {}) {
  const baseUrl = normalizeTursoUrl(url);
  const endpoint = `${baseUrl}/v2/pipeline`;
  const headers = { 'Content-Type': 'application/json' };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;

  async function pipeline(requests) {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ requests: [...requests, { type: 'close' }] }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Turso HTTP ${res.status}: ${detail || res.statusText}`);
    }
    const payload = await res.json();
    return payload.results ?? [];
  }

  async function execute(sql, args = []) {
    const [entry] = await pipeline([
      { type: 'execute', stmt: { sql, args: args.map(encodeArg) } },
    ]);
    if (!entry) throw new Error('Turso returned an empty response.');
    if (entry.type === 'error') {
      throw new Error(entry.error?.message ?? 'Turso query failed.');
    }
    return formatExecResult(entry.response?.result);
  }

  async function batch(statements) {
    if (!statements.length) return [];
    const steps = statements.map((item, idx) => {
      const sql = typeof item === 'string' ? item : item.sql;
      const args = typeof item === 'string' ? [] : (item.args ?? []);
      const stmt = { sql, args: args.map(encodeArg) };
      return idx === 0 ? { stmt } : { condition: { type: 'ok', step: idx - 1 }, stmt };
    });
    const [entry] = await pipeline([{ type: 'batch', batch: { steps } }]);
    if (!entry) throw new Error('Turso returned an empty batch response.');
    if (entry.type === 'error') {
      throw new Error(entry.error?.message ?? 'Turso batch failed.');
    }
    const batchRes = entry.response?.result ?? entry.response ?? {};
    const stepError = (batchRes.step_errors ?? []).find(Boolean);
    if (stepError) {
      throw new Error(stepError.message ?? 'Turso batch step failed.');
    }
    return (batchRes.step_results ?? []).map((r) => formatExecResult(r));
  }

  return {
    isRemote: true,

    async exec(sql) {
      const statements = String(sql)
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean);
      await batch(statements);
    },

    batch,

    prepare(sql) {
      return {
        async get(...args) {
          const { rows } = await execute(sql, args);
          return rows[0];
        },
        async all(...args) {
          const { rows } = await execute(sql, args);
          return rows;
        },
        async run(...args) {
          const { changes, lastInsertRowid } = await execute(sql, args);
          return { changes, lastInsertRowid };
        },
      };
    },
  };
}
