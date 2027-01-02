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

test('sync rows use stable keys and account ownership', () => {
  const rows = rowsForData('11111111-1111-4111-8111-111111111111', {
    tasks: [{ text: 'Study', when: '', cat: 'Academics', done: false }],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user_id, '11111111-1111-4111-8111-111111111111');
  assert.equal(rows[0].legacy_key, 'sync:tasks:tasks:0');
  assert.equal(rows[0].payload._cloudKey, 'tasks:0');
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
