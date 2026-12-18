const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function loadWorker() {
  const workerUrl = pathToFileURL(path.resolve(__dirname, '..', 'cloudflare-d1', 'worker.js')).href;
  return import(workerUrl);
}

function createMockDb(initialNotes = []) {
  const notes = initialNotes.map(n => ({ ...n }));
  let appStateVersion = 5;
  let lastUpdatedBy = 'Đ';

  return {
    notes,
    getVersion: () => appStateVersion,
    getLastUpdatedBy: () => lastUpdatedBy,
    prepare(sql) {
      let boundArgs = [];
      const stmt = {
        sql,
        bind(...args) {
          boundArgs = args;
          return stmt;
        },
        async all() {
          if (/SELECT id, title, content FROM notes/i.test(sql)) {
            return { results: notes.map(n => ({ id: n.id, title: n.title, content: n.content })) };
          }
          return { results: [] };
        },
        async run() {
          if (/INSERT INTO notes/i.test(sql)) {
            const [id, title, content, pinned, sortOrder, createdAt, updatedAt] = boundArgs;
            notes.push({ id, title, content, sensitive: 0, pinned, sort_order: sortOrder, created_at: createdAt, updated_at: updatedAt });
          } else if (/UPDATE notes SET content = \?, pinned = 1, updated_at = \? WHERE id = \?/i.test(sql)) {
            const [content, updatedAt, id] = boundArgs;
            const target = notes.find(n => n.id === id);
            if (target) {
              target.content = content;
              target.pinned = 1;
              target.updated_at = updatedAt;
            }
          } else if (/UPDATE notes SET content = \?, updated_at = \? WHERE id = \?/i.test(sql)) {
            const [content, updatedAt, id] = boundArgs;
            const target = notes.find(n => n.id === id);
            if (target) {
              target.content = content;
              target.updated_at = updatedAt;
            }
          } else if (/INSERT INTO app_state/i.test(sql)) {
            appStateVersion += 1;
            lastUpdatedBy = 'Shortcut';
          }
          return { success: true };
        }
      };
      return stmt;
    },
    async batch(statements) {
      const results = [];
      for (const st of statements) {
        results.push(await st.run());
      }
      return results;
    }
  };
}

test('formatShortcutNoteLine formats timestamp in Asia/Ho_Chi_Minh (UTC+7)', async () => {
  const { formatShortcutNoteLine } = await loadWorker();
  // 2026-12-18T06:45:00Z == 18/12/2026 13:45 VN
  const line = formatShortcutNoteLine('  Mua thêm cà phê  ', new Date('2026-12-18T06:45:00Z'));
  assert.equal(line, '- [18/12/2026 13:45] Mua thêm cà phê');
  assert.equal(formatShortcutNoteLine('   '), '');
});

test('appendShortcutNoteContent appends cleanly without extra blank lines', async () => {
  const { appendShortcutNoteContent } = await loadWorker();
  assert.equal(appendShortcutNoteContent('', '- [18/12/2026 13:45] Ý tưởng 1'), '- [18/12/2026 13:45] Ý tưởng 1');
  assert.equal(
    appendShortcutNoteContent('- [18/12/2026 13:45] Ý tưởng 1\n\n', '- [18/12/2026 14:00] Ý tưởng 2'),
    '- [18/12/2026 13:45] Ý tưởng 1\n- [18/12/2026 14:00] Ý tưởng 2'
  );
});

test('verifyShortcutKey validates X-Shortcut-Key, Bearer token, and body key', async () => {
  const { verifyShortcutKey } = await loadWorker();
  const env = { SHORTCUT_API_KEY: 'super-secret-123' };

  assert.equal(verifyShortcutKey(new Request('https://example.com'), {}).status, 503);
  assert.equal(verifyShortcutKey(new Request('https://example.com'), env).status, 401);
  assert.equal(
    verifyShortcutKey(new Request('https://example.com', { headers: { 'X-Shortcut-Key': 'wrong' } }), env).status,
    401
  );
  assert.equal(
    verifyShortcutKey(new Request('https://example.com', { headers: { 'X-Shortcut-Key': 'super-secret-123' } }), env).ok,
    true
  );
  assert.equal(
    verifyShortcutKey(new Request('https://example.com', { headers: { Authorization: 'Bearer super-secret-123' } }), env).ok,
    true
  );
  assert.equal(
    verifyShortcutKey(new Request('https://example.com'), env, 'super-secret-123').ok,
    true
  );
});

test('POST /api/shortcut/note creates "Ghi Chú Chung" then appends without duplicating and bumps version', async () => {
  const workerMod = await loadWorker();
  const worker = workerMod.default;
  const mockDb = createMockDb();
  const env = { SHORTCUT_API_KEY: 'test-key-xyz', DB: mockDb };

  // 1. First request creates "Ghi Chú Chung"
  const res1 = await worker.fetch(new Request('https://duospace-api.duc-todo-api.workers.dev/api/shortcut/note', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shortcut-Key': 'test-key-xyz' },
    body: JSON.stringify({ note: 'Thử ghi chú 1 2 3' })
  }), env);
  assert.equal(res1.status, 200);
  const data1 = await res1.json();
  assert.equal(data1.success, true);
  assert.equal(data1.created, true);
  assert.equal(data1.title, 'Ghi Chú Chung');
  assert.equal(data1.noteId, workerMod.DEFAULT_SHORTCUT_NOTE_ID);
  assert.equal(mockDb.notes.length, 1);
  assert.equal(mockDb.notes[0].pinned, 1);
  assert.equal(mockDb.notes[0].sort_order, 0);
  assert.equal(mockDb.getVersion(), 6);
  assert.equal(mockDb.getLastUpdatedBy(), 'Shortcut');

  // 2. Second request appends to the exact same note and keeps it pinned even if unpinned
  mockDb.notes[0].pinned = 0;
  const res2 = await worker.fetch(new Request('https://duospace-api.duc-todo-api.workers.dev/api/shortcut/note', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shortcut-Key': 'test-key-xyz' },
    body: JSON.stringify({ note: 'Ghi chú thứ hai' })
  }), env);
  assert.equal(res2.status, 200);
  const data2 = await res2.json();
  assert.equal(data2.success, true);
  assert.equal(data2.created, false);
  assert.equal(mockDb.notes.length, 1);
  assert.equal(mockDb.notes[0].pinned, 1);
  assert.equal(mockDb.notes[0].content.split('\n').length, 2);
  assert.match(mockDb.notes[0].content, /Thử ghi chú 1 2 3\n-\s\[\d{2}\/\d{2}\/\d{4}\s\d{2}:\d{2}\]\sGhi chú thứ hai$/);
  assert.equal(mockDb.getVersion(), 7);

  // 3. Rejects empty note and bad key
  const resEmpty = await worker.fetch(new Request('https://duospace-api.duc-todo-api.workers.dev/api/shortcut/note', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shortcut-Key': 'test-key-xyz' },
    body: JSON.stringify({ note: '   ' })
  }), env);
  assert.equal(resEmpty.status, 400);

  const resUnauth = await worker.fetch(new Request('https://duospace-api.duc-todo-api.workers.dev/api/shortcut/note', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shortcut-Key': 'bad-key' },
    body: JSON.stringify({ note: 'Hack' })
  }), env);
  assert.equal(resUnauth.status, 401);
});
