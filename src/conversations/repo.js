import { randomUUID } from 'node:crypto';
import { now } from '../db.js';

export function createConversationsRepo(db) {
  const listStmt = db.prepare(`
    SELECT c.id, c.title, c.model, c.created_at, c.updated_at,
           (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
      FROM conversations c
     ORDER BY c.updated_at DESC
  `);
  const getStmt = db.prepare('SELECT * FROM conversations WHERE id = ?');
  const insertStmt = db.prepare(
    'INSERT INTO conversations (id, title, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  );
  const touchStmt = db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?');
  const messagesStmt = db.prepare(
    'SELECT id, role, content, created_at FROM messages WHERE conversation_id = ? ORDER BY id',
  );
  const recentStmt = db.prepare(
    'SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT ?',
  );
  const insertMessageStmt = db.prepare(
    'INSERT INTO messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)',
  );

  return {
    async list() {
      return (await listStmt.all()).map((row) => ({
        id: row.id,
        title: row.title,
        model: row.model,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        messageCount: row.message_count,
      }));
    },

    async get(id) {
      const row = await getStmt.get(id);
      if (!row) return null;
      const messages = await messagesStmt.all(id);
      return {
        id: row.id,
        title: row.title,
        model: row.model,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        messages: messages.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          createdAt: m.created_at,
        })),
      };
    },

    async create({ title = 'New study session', model = null } = {}) {
      const id = randomUUID();
      const timestamp = now();
      await insertStmt.run(id, title.slice(0, 200), model, timestamp, timestamp);
      return this.get(id);
    },

    async setModel(id, model) {
      await db.prepare('UPDATE conversations SET model = ? WHERE id = ?').run(model, id);
    },

    async rename(id, title) {
      const clean = String(title ?? '').trim().slice(0, 200);
      if (!clean) return null;
      await db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(clean, id);
      return this.get(id);
    },

    async remove(id) {
      const results = await db.batch([
        { sql: 'DELETE FROM messages WHERE conversation_id = ?', args: [id] },
        { sql: 'DELETE FROM conversations WHERE id = ?', args: [id] },
      ]);
      return results[1].changes > 0;
    },

    async addMessage(conversationId, role, content) {
      const timestamp = now();
      const { lastInsertRowid } = await insertMessageStmt.run(conversationId, role, content, timestamp);
      await touchStmt.run(timestamp, conversationId);
      return { id: Number(lastInsertRowid), role, content, createdAt: timestamp };
    },

    async recentMessages(id, limit = 12) {
      return (await recentStmt.all(id, limit)).reverse();
    },
  };
}
