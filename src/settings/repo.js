export function createSettingsRepo(db) {
  const getStmt = db.prepare('SELECT value FROM settings WHERE key = ?');
  const setStmt = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );

  return {
    async get(key, fallback = null) {
      const row = await getStmt.get(key);
      return row ? row.value : fallback;
    },
    async set(key, value) {
      await setStmt.run(key, String(value));
      return value;
    },
  };
}
