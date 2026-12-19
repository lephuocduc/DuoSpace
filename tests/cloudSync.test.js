const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createMockElement, createSandbox, loadScripts } = require('./helpers/loadScript');

async function loadWorker() {
  const workerUrl = pathToFileURL(path.resolve(__dirname, '..', 'cloudflare-d1', 'worker.js')).href;
  return import(workerUrl);
}

function setupCloudSync(mockFetch) {
  const elements = {
    cloudSyncStatus: createMockElement('cloudSyncStatus')
  };
  const ctx = createSandbox({ elements, fetch: mockFetch });
  loadScripts(ctx, ['js/config.js', 'js/utils.js', 'js/storage.js', 'js/modules/cloudSync.js']);

  ctx.authManager = {
    currentUser: { email: 'leducst1@gmail.com' },
    authStateResolved: true,
    matchedProfile: { code: 'Đ' },
    async getIdToken() { return 'mock-id-token'; }
  };

  const storage = new ctx.Storage();
  const sync = new ctx.CloudSync(storage);
  ctx.app = { data: storage.getData(), render() {} };
  return { ctx, storage, sync };
}

test('pullFromCloud pushes fresh pending local notes when already synced at matching version', async () => {
  const calls = [];
  const { storage, sync } = setupCloudSync(async (url, opts) => {
    calls.push({ url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null });
    if (url.includes('/api/sync/check')) {
      return {
        ok: true,
        status: 200,
        headers: { get() { return null; } },
        async json() { return { success: true, changed: false, version: 10 }; }
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get() { return null; } },
      async json() { return { success: true, version: 11 }; }
    };
  });

  // Device was previously synced at version 10, user added a note and refreshed within 5 min
  sync.localVersion = 10;
  const data = storage.getData();
  data.notes = [{ id: 'note-1', title: 'Wifi nhà', content: '12345678' }];
  storage.save(data);
  sync._setPendingPush(true);

  const result = await sync.pullFromCloud(false);
  assert.equal(result, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].body.baseVersion, 10);
  assert.equal(calls[1].body.notes.length, 1);
  assert.equal(calls[1].body.notes[0].title, 'Wifi nhà');
  assert.equal(sync.hasPendingPush, false);
  assert.equal(sync.hasCompletedInitialPull, true);
});

test('pullFromCloud NEVER pushes when localVersion is 0 (old machine / first login)', async () => {
  const calls = [];
  const { storage, sync } = setupCloudSync(async (url, opts) => {
    calls.push({ url, method: opts.method });
    return {
      ok: true,
      status: 200,
      headers: { get() { return null; } },
      async json() {
        return {
          success: true,
          version: 782,
          data: {
            usdRate: 25850,
            todos: [{ id: 't-cloud', title: 'Latest Cloud Todo' }],
            bikeMaintenances: [{ id: 'm-cloud', bike: 'Grande', title: 'Thay nhớt máy', odo: 15300 }]
          }
        };
      }
    };
  });

  // Simulate old machine with stale Sep 17 data, localVersion = 0, and fresh pendingPush flag
  sync.localVersion = 0;
  const data = storage.getData();
  data.todos = [{ id: 't-old', title: 'Old Sep 17 Todo' }];
  data.bikeMaintenances = [{ id: 'm-old', bike: 'NMAX', title: 'Old ODO', odo: 123 }];
  storage.save(data);
  sync._setPendingPush(true);

  const result = await sync.pullFromCloud(false);
  assert.equal(result, true);
  assert.equal(calls.some(c => c.method === 'POST'), false, 'Old machine with localVersion=0 must NEVER POST over Cloud');
  assert.equal(sync.hasPendingPush, false);
  assert.equal(sync.localVersion, 782);
  assert.equal(storage.getData().todos[0].title, 'Latest Cloud Todo');
  assert.equal(storage.getData().bikeMaintenances[0].odo, 15300);
});

test('pullFromCloud preserves local notes if cloud response omits notes field', async () => {
  const { storage, sync } = setupCloudSync(async () => ({
    ok: true,
    status: 200,
    headers: { get() { return null; } },
    async json() {
      return {
        success: true,
        version: 5,
        data: { usdRate: 25400, todos: [] }
      };
    }
  }));

  const data = storage.getData();
  data.notes = [{ id: 'note-2', title: 'Ghi chú quan trọng', content: 'Nội dung' }];
  storage.save(data);

  await sync.pullFromCloud(true);
  assert.equal(storage.getData().notes.length, 1);
  assert.equal(storage.getData().notes[0].title, 'Ghi chú quan trọng');
});

test('pullFromCloud discards stale pending push (> 5 min) and pulls fresh Cloud data instead', async () => {
  const calls = [];
  const { storage, sync } = setupCloudSync(async (url, opts) => {
    calls.push({ url, method: opts.method });
    return {
      ok: true,
      status: 200,
      headers: { get() { return null; } },
      async json() {
        return {
          success: true,
          version: 10,
          data: { usdRate: 25400, todos: [{ id: 't1', title: 'Cloud todo' }], investments: [] }
        };
      }
    };
  });

  sync.localVersion = 10;
  sync._setPendingPush(true);
  sync.pendingPushAt = Date.now() - (60 * 60 * 1000);

  const result = await sync.pullFromCloud(false);
  assert.equal(result, true);
  assert.equal(calls.some(c => c.method === 'POST'), false, 'Stale session must NOT POST over Cloud');
  assert.equal(sync.hasPendingPush, false);
  assert.equal(storage.getData().todos[0].title, 'Cloud todo');
});

test('pullFromCloud discards pending push if Cloud already has a newer version from another device', async () => {
  const calls = [];
  const { storage, sync } = setupCloudSync(async (url, opts) => {
    calls.push({ url, method: opts.method });
    if (url.includes('/api/sync/check')) {
      return {
        ok: true,
        status: 200,
        headers: { get() { return null; } },
        async json() { return { success: true, changed: true, version: 20 }; }
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get() { return null; } },
      async json() {
        return {
          success: true,
          version: 20,
          data: { usdRate: 25400, todos: [{ id: 't2', title: 'Newer device todo' }], investments: [] }
        };
      }
    };
  });

  sync.localVersion = 15;
  sync._setPendingPush(true);

  const result = await sync.pullFromCloud(false);
  assert.equal(result, true);
  assert.equal(calls.some(c => c.method === 'POST'), false, 'Older localVersion must NOT overwrite newer Cloud version');
  assert.equal(sync.hasPendingPush, false);
  assert.equal(storage.getData().todos[0].title, 'Newer device todo');
});

test('debouncePushToCloud and pushToCloud are blocked before initial Cloud pull completes', async () => {
  let fetchCalled = false;
  const { sync } = setupCloudSync(async () => {
    fetchCalled = true;
    return { ok: true, status: 200, headers: { get() { return null; } }, async json() { return { success: true }; } };
  });

  sync.hasCompletedInitialPull = false;
  sync.debouncePushToCloud(10);
  assert.equal(sync.hasPendingPush, false, 'Must not mark pending push before initial pull');

  const pushed = await sync.pushToCloud();
  assert.equal(pushed, false, 'Must refuse pushToCloud before initial pull');
  assert.equal(fetchCalled, false);
});

test('pushToCloud handles 409 Conflict by discarding pending push and pulling latest Cloud state', async () => {
  const calls = [];
  const { storage, sync } = setupCloudSync(async (url, opts) => {
    calls.push({ url, method: opts.method });
    if (opts.method === 'POST') {
      return {
        ok: false,
        status: 409,
        headers: { get() { return '30'; } },
        async json() { return { success: false, conflict: true, serverVersion: 30 }; }
      };
    }
    return {
      ok: true,
      status: 200,
      headers: { get() { return null; } },
      async json() {
        return {
          success: true,
          version: 30,
          data: { usdRate: 25800, todos: [{ id: 'cloud-30', title: 'Cloud v30' }] }
        };
      }
    };
  });

  sync.hasCompletedInitialPull = true;
  sync.localVersion = 25;
  const data = storage.getData();
  data.todos = [{ id: 'local-stale', title: 'Stale v25' }];
  storage.save(data);
  sync._setPendingPush(true);

  const pushed = await sync.pushToCloud();
  assert.equal(pushed, false);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[1].method, 'GET');
  assert.equal(sync.hasPendingPush, false);
  assert.equal(sync.localVersion, 30);
  assert.equal(storage.getData().todos[0].title, 'Cloud v30');
});

test('Worker checkSyncVersionConflict blocks missing or stale baseVersion and allows matching or forceOverwrite', async () => {
  const { checkSyncVersionConflict } = await loadWorker();

  // Empty DB (serverVersion 0) allows first push
  assert.equal(checkSyncVersionConflict(0, {}).ok, true);

  // Old cached JS client without baseVersion -> 409
  const missingRes = checkSyncVersionConflict(782, { todos: [] }, null);
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.reason, 'missing_base_version');

  // Stale client with baseVersion < serverVersion -> 409
  const staleRes = checkSyncVersionConflict(782, { baseVersion: 120 }, '120');
  assert.equal(staleRes.ok, false);
  assert.equal(staleRes.reason, 'stale_version');

  // Up-to-date client with baseVersion === serverVersion -> allowed
  assert.equal(checkSyncVersionConflict(782, { baseVersion: 782 }).ok, true);

  // Explicit backup restore with forceOverwrite: true -> allowed
  assert.equal(checkSyncVersionConflict(782, { baseVersion: 0, forceOverwrite: true }).ok, true);
});

test('Worker CORS whitelist only allows GitHub Pages and localhost origins', async () => {
  const { isAllowedCorsOrigin, getCorsHeaders } = await loadWorker();

  assert.equal(isAllowedCorsOrigin('https://lephuocduc.github.io'), true);
  assert.equal(isAllowedCorsOrigin('http://localhost:3000'), true);
  assert.equal(isAllowedCorsOrigin('http://127.0.0.1:8787'), true);
  assert.equal(isAllowedCorsOrigin('https://evil.example.com'), false);
  assert.equal(isAllowedCorsOrigin('https://lephuocduc.github.io.evil.com'), false);

  const allowedHeaders = getCorsHeaders(new Request('https://api.example.com', { headers: { Origin: 'https://lephuocduc.github.io' } }));
  assert.equal(allowedHeaders['Access-Control-Allow-Origin'], 'https://lephuocduc.github.io');
  assert.equal(allowedHeaders['Vary'], 'Origin');

  const blockedHeaders = getCorsHeaders(new Request('https://api.example.com', { headers: { Origin: 'https://evil.example.com' } }));
  assert.equal(blockedHeaders['Access-Control-Allow-Origin'], undefined);
});

test('Worker appendDeleteRemovedStatements deletes only removed IDs instead of wiping full table', async () => {
  const { appendDeleteRemovedStatements } = await loadWorker();
  const prepared = [];
  const mockDb = {
    prepare(sql) {
      return {
        sql,
        bind(...args) {
          return { sql, args };
        }
      };
    }
  };

  // Non-empty IDs -> DELETE WHERE id NOT IN (?, ?)
  await appendDeleteRemovedStatements(prepared, mockDb, 'todos', ['t1', 't2'], false);
  assert.equal(prepared.length, 1);
  assert.equal(prepared[0].sql, 'DELETE FROM todos WHERE id NOT IN (?, ?)');
  assert.deepEqual(prepared[0].args, ['t1', 't2']);

  // Empty array without allowEmpty -> no delete statement
  const emptyBlocked = [];
  await appendDeleteRemovedStatements(emptyBlocked, mockDb, 'notes', [], false);
  assert.equal(emptyBlocked.length, 0);

  // Empty array with allowEmpty: true -> full table delete
  const emptyAllowed = [];
  await appendDeleteRemovedStatements(emptyAllowed, mockDb, 'notes', [], true);
  assert.equal(emptyAllowed.length, 1);
  assert.equal(emptyAllowed[0].sql, 'DELETE FROM notes');
});
