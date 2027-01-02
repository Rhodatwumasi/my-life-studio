const assert = require('node:assert/strict');
const test = require('node:test');
const {
  mergePlannerData,
  rowsForData,
  runSync,
  uploadPrivateVisionBoard,
} = require('../lib/cloud-sync.js');

test('cloud merge adds missing cloud records and keeps local edits on conflicts', () => {
  const local = {
    tasks: [{ _cloudKey: 'tasks:0', text: 'Local edit', when: '', cat: 'Personal', done: false }],
    events: [],
    settings: {},
  };
  const result = mergePlannerData(local, [{
    collection: 'tasks',
    payload: { _cloudKey: 'tasks:0', text: 'Cloud edit', when: '', cat: 'Personal', done: false },
    position: 0,
  }, {
    collection: 'tasks',
    payload: { _cloudKey: 'tasks:1', text: 'Cloud-only task', when: '', cat: 'Personal', done: false },
    position: 1,
  }]);

  assert.equal(result.data.tasks[0].text, 'Local edit');
  assert.equal(result.data.tasks[1].text, 'Cloud-only task');
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.data.settings.syncConflicts.length, 1);
});

test('choosing the local copy suppresses the same conflict for one sync attempt', () => {
  const result = mergePlannerData({
    tasks: [{ _cloudKey: 'tasks:0', text: 'Keep local' }],
    settings: { cloudPreferLocal: [{ collection: 'tasks', key: 'tasks:0' }] },
  }, [{
    collection: 'tasks',
    payload: { _cloudKey: 'tasks:0', text: 'Cloud version' },
    position: 0,
  }]);

  assert.equal(result.conflicts.length, 0);
  assert.equal(result.data.tasks[0].text, 'Keep local');
});

test('migrated records match collection positions and preserve migration keys on upsert', () => {
  const migrationKey = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:journal:0';
  const result = mergePlannerData({ journal: [{ title: 'Private page' }], settings: {} }, [{
    collection: 'journal',
    payload: { title: 'Private page' },
    position: 0,
    legacy_key: migrationKey,
  }]);

  assert.equal(result.data.journal.length, 1);
  assert.equal(result.data.journal[0]._cloudKey, 'journal:0');
  const rows = rowsForData('user-id', result.data, [{
    collection: 'journal',
    payload: { title: 'Private page' },
    position: 0,
    legacy_key: migrationKey,
  }]);
  assert.equal(rows.find((row) => row.collection === 'journal').legacy_key, migrationKey);
});

test('sync rows use stable keys and account ownership', () => {
  const rows = rowsForData('11111111-1111-4111-8111-111111111111', {
    tasks: [{ text: 'Study', when: '', cat: 'Academics', done: false }],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user_id, '11111111-1111-4111-8111-111111111111');
  assert.equal(rows[0].legacy_key, 'sync:tasks:tasks:0');
  assert.equal(rows[0].payload._cloudKey, 'tasks:0');
  assert.equal(rows[0].is_deleted, false);
});

test('cloud tombstones prevent deleted records from being restored during merge', () => {
  const result = mergePlannerData({
    journal: [{ _cloudKey: 'journal:0', title: 'Deleted private page' }],
    settings: {},
  }, [{
    collection: 'journal',
    payload: { _cloudKey: 'journal:0' },
    position: 0,
    legacy_key: 'sync:journal:journal:0',
    is_deleted: true,
  }]);

  assert.deepEqual(result.data.journal, []);
});

test('a new record at a deleted record’s old array position remains distinct', () => {
  const result = mergePlannerData({
    tasks: [{ _cloudKey: 'tasks:new-record', text: 'Replacement item' }],
    settings: {},
  }, [{
    collection: 'tasks',
    payload: { _cloudKey: 'tasks:0' },
    position: 0,
    is_deleted: true,
  }]);

  assert.deepEqual(result.data.tasks, [{
    _cloudKey: 'tasks:new-record',
    text: 'Replacement item',
  }]);
});

test('offline deletion intent is written as a tombstone without re-uploading private content', async () => {
  const cloudRows = [{
    collection: 'journal',
    payload: { _cloudKey: 'journal:0', title: 'Private journal entry' },
    position: 0,
    legacy_key: 'sync:journal:journal:0',
    is_deleted: false,
  }];
  let upserted;
  const result = await runSync({
    client: {
      from() {
        let orderCount = 0;
        return {
          select() { return this; },
          eq() { return this; },
          order() {
            orderCount += 1;
            return orderCount === 2 ? Promise.resolve({ data: cloudRows, error: null }) : this;
          },
          upsert(rows) { upserted = rows; return Promise.resolve({ error: null }); },
        };
      },
    },
    userId: 'user-id',
    localData: {
      journal: [{ _cloudKey: 'journal:0', title: 'Private journal entry' }],
      settings: { cloudDeletedKeys: [{ collection: 'journal', key: 'journal:0' }] },
    },
    online: true,
  });

  assert.equal(result.state, 'synced');
  assert.deepEqual(result.data.journal, []);
  assert.deepEqual(result.data.settings.cloudDeletedKeys, []);
  assert.equal(upserted.length, 1);
  assert.equal(upserted[0].is_deleted, true);
  assert.deepEqual(upserted[0].payload, { _cloudKey: 'journal:0' });
  assert.equal(JSON.stringify(upserted).includes('Private journal entry'), false);
});

test('offline deletion creates a tombstone even when no cloud copy exists yet', async () => {
  let upserted;
  const result = await runSync({
    client: {
      from() {
        let orderCount = 0;
        return {
          select() { return this; },
          eq() { return this; },
          order() {
            orderCount += 1;
            return orderCount === 2 ? Promise.resolve({ data: [], error: null }) : this;
          },
          upsert(rows) { upserted = rows; return Promise.resolve({ error: null }); },
        };
      },
    },
    userId: 'user-id',
    localData: {
      tasks: [],
      settings: { cloudDeletedKeys: [{ collection: 'tasks', key: 'tasks:stable-id' }] },
    },
    online: true,
  });

  assert.equal(result.state, 'synced');
  assert.equal(upserted.length, 1);
  assert.equal(upserted[0].is_deleted, true);
  assert.equal(upserted[0].legacy_key, 'sync:tasks:tasks:stable-id');
  assert.deepEqual(upserted[0].payload, { _cloudKey: 'tasks:stable-id' });
});

test('offline sync preserves local data and reports pending status', async () => {
  const local = { tasks: [{ text: 'Offline task' }], settings: {} };
  const statuses = [];
  const result = await runSync({
    client: { from: () => assert.fail('Cloud must not be called offline') },
    userId: '11111111-1111-4111-8111-111111111111',
    localData: local,
    online: false,
    onStatus: (status) => statuses.push(status),
  });
  assert.equal(result.state, 'offline');
  assert.deepEqual(result.data, local);
  assert.deepEqual(statuses, [{ state: 'offline', pending: true }]);
});

test('private vision upload validates image size and MIME type', async () => {
  await assert.rejects(
    uploadPrivateVisionBoard({
      client: {},
      userId: '11111111-1111-4111-8111-111111111111',
      file: new Blob(['x'], { type: 'text/plain' }),
    }),
    /JPEG, PNG or WebP/,
  );
  await assert.rejects(
    uploadPrivateVisionBoard({
      client: {},
      userId: '11111111-1111-4111-8111-111111111111',
      file: new Blob([new Uint8Array(2 * 1024 * 1024 + 1)], { type: 'image/png' }),
    }),
    /2 MB/,
  );
});
