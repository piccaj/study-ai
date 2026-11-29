import { randomUUID } from 'node:crypto';
import { now } from '../db.js';
import { chunkText } from './chunk.js';
import { appendPageDescriptions } from './vision.js';

export function createNotesRepo(db) {
  const insertNote = db.prepare(`
    INSERT INTO notes (id, title, filename, mime_type, size_bytes, content, char_count, page_count,
                       vision_status, vision_model, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const getNoteStmt = db.prepare('SELECT * FROM notes WHERE id = ?');
  const listNotesStmt = db.prepare(`
    SELECT id, title, filename, mime_type, size_bytes, char_count, page_count, vision_status, vision_model,
           created_at, updated_at
    FROM notes ORDER BY created_at DESC
  `);
  const listPagesStmt = db.prepare(
    'SELECT idx, mime_type, width, height, description FROM note_pages WHERE note_id = ? ORDER BY idx',
  );
  const getPageStmt = db.prepare('SELECT mime_type, image FROM note_pages WHERE note_id = ? AND idx = ?');

  async function indexChunks(noteId, content) {
    const chunks = chunkText(content);
    const statements = [
      { sql: 'DELETE FROM note_chunks_fts WHERE note_id = ?', args: [noteId] },
      { sql: 'DELETE FROM note_chunks WHERE note_id = ?', args: [noteId] },
      ...chunks.map((text, idx) => ({
        sql: 'INSERT INTO note_chunks (note_id, idx, text) VALUES (?, ?, ?)',
        args: [noteId, idx, text],
      })),
    ];
    if (chunks.length) {
      statements.push({
        sql: 'INSERT INTO note_chunks_fts (text, chunk_id, note_id) SELECT text, id, note_id FROM note_chunks WHERE note_id = ?',
        args: [noteId],
      });
    }
    await db.batch(statements);
    return chunks.length;
  }

  return {
    async list() {
      return (await listNotesStmt.all()).map(publicNote);
    },

    async get(id) {
      const row = await getNoteStmt.get(id);
      if (!row) return null;
      const pages = await listPagesStmt.all(id);
      return { ...publicNote(row), content: row.content, pages: pages.map(publicPage) };
    },

    async create({ title, filename, mimetype, buffer, content, pageCount = 0 }) {
      const id = randomUUID();
      const timestamp = now();
      const cleanTitle = (title || filename).trim().slice(0, 200);
      await insertNote.run(
        id,
        cleanTitle,
        filename,
        mimetype || 'application/octet-stream',
        buffer.length,
        content,
        content.length,
        pageCount,
        'none',
        null,
        timestamp,
        timestamp,
      );
      await indexChunks(id, content);
      return this.get(id);
    },

    /** Replace the stored page images for a note, keeping any descriptions already set. */
    async setPages(id, pages) {
      const statements = [
        { sql: 'DELETE FROM note_pages WHERE note_id = ?', args: [id] },
        ...pages.map((page) => ({
          sql: `INSERT INTO note_pages (note_id, idx, mime_type, width, height, description, image)
                VALUES (?, ?, ?, ?, ?, ?, ?)`,
          args: [
            id,
            page.idx,
            page.mime,
            page.width ?? null,
            page.height ?? null,
            page.description ?? null,
            page.data,
          ],
        })),
        {
          sql: 'UPDATE notes SET page_count = ?, updated_at = ? WHERE id = ?',
          args: [pages.length, now(), id],
        },
      ];
      await db.batch(statements);
      return this.get(id);
    },

    /** Record vision results and fold their text into the note body for search. */
    async applyVision(id, { descriptions, model }) {
      const existing = await getNoteStmt.get(id);
      if (!existing) return null;
      if (!descriptions.length) return this.get(id);

      const succeeded = descriptions.filter((p) => p.description).length;
      const status = succeeded === 0 ? 'failed' : succeeded < descriptions.length ? 'partial' : 'done';
      const content = appendPageDescriptions(existing.content, descriptions);

      const statements = [
        ...descriptions
          .filter((page) => page.description)
          .map((page) => ({
            sql: 'UPDATE note_pages SET description = ? WHERE note_id = ? AND idx = ?',
            args: [page.description, id, page.idx],
          })),
        {
          sql: 'UPDATE notes SET content = ?, char_count = ?, vision_status = ?, vision_model = ?, updated_at = ? WHERE id = ?',
          args: [content, content.length, status, model, now(), id],
        },
      ];
      await db.batch(statements);
      await indexChunks(id, content);
      return this.get(id);
    },

    async getPage(id, idx) {
      const row = await getPageStmt.get(id, idx);
      return row ? { mimeType: row.mime_type, image: row.image } : null;
    },

    async rename(id, title) {
      const cleanTitle = String(title ?? '').trim().slice(0, 200);
      if (!cleanTitle) return null;
      await db.prepare('UPDATE notes SET title = ?, updated_at = ? WHERE id = ?').run(cleanTitle, now(), id);
      return this.get(id);
    },

    async updateContent(id, content) {
      const existing = await getNoteStmt.get(id);
      if (!existing) return null;
      await db
        .prepare('UPDATE notes SET content = ?, char_count = ?, updated_at = ? WHERE id = ?')
        .run(content, content.length, now(), id);
      await indexChunks(id, content);
      return this.get(id);
    },

    async remove(id) {
      const results = await db.batch([
        { sql: 'DELETE FROM note_chunks_fts WHERE note_id = ?', args: [id] },
        { sql: 'DELETE FROM note_chunks WHERE note_id = ?', args: [id] },
        { sql: 'DELETE FROM note_pages WHERE note_id = ?', args: [id] },
        { sql: 'DELETE FROM notes WHERE id = ?', args: [id] },
      ]);
      return results[3].changes > 0;
    },

    /** BM25 search over note chunks. Queries with no usable tokens match nothing. */
    async search(query, limit = 6) {
      const tokens = tokenizeQuery(query);
      if (!tokens.length) return [];

      const match = tokens.map((t) => `"${t}"*`).join(' OR ');
      const rows = await db
        .prepare(
          `SELECT f.note_id, f.chunk_id, f.text, n.title
             FROM note_chunks_fts f
             JOIN notes n ON n.id = f.note_id
            WHERE note_chunks_fts MATCH ?
            ORDER BY bm25(note_chunks_fts)
            LIMIT ?`,
        )
        .all(match, limit);

      return rows.map((row) => ({
        noteId: row.note_id,
        chunkId: row.chunk_id,
        title: row.title,
        text: row.text,
      }));
    },

    /** Representative chunks across uploaded notes for broad summary/quiz/visual prompts. */
    async sampleChunks(limit = 8) {
      const rows = await db
        .prepare(
          `SELECT c.note_id, c.id AS chunk_id, c.text, n.title
             FROM note_chunks c
             JOIN notes n ON n.id = c.note_id
            ORDER BY c.idx ASC, n.created_at DESC
            LIMIT ?`,
        )
        .all(limit);

      return rows.map((row) => ({
        noteId: row.note_id,
        chunkId: row.chunk_id,
        title: row.title,
        text: row.text,
      }));
    },
  };
}

function publicPage(row) {
  return { idx: row.idx, mimeType: row.mime_type, width: row.width, height: row.height, description: row.description };
}

function publicNote(row) {
  return {
    id: row.id,
    title: row.title,
    filename: row.filename,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    charCount: row.char_count,
    pageCount: row.page_count ?? 0,
    visionStatus: row.vision_status ?? 'none',
    visionModel: row.vision_model ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function tokenizeQuery(query) {
  return [
    ...new Set(
      String(query ?? '')
        .toLowerCase()
        .split(/[^a-z0-9\u00c0-\u024f]+/)
        .filter((t) => t.length > 2)
        .slice(0, 12),
    ),
  ];
}
