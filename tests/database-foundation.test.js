const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  LEGACY_STORAGE_KEY,
  migrateLegacyData,
  prepareLegacyMigration,
} = require('../lib/legacy-migration.mjs');

const USER_ID = '11111111-1111-4111-8111-111111111111';
const MIGRATION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REPOSITORY_ROOT = path.join(__dirname, '..');

function createStorage(values = {}) {
  const store = new Map(Object.entries(values));
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    values: store,
  };
}

function legacyData() {
  return {
    name: 'Existing planner',
    avatar: '🌷',
    theme: 'rose',
    tasks: [{ text: 'Keep my task', when: '', cat: 'Personal', done: false }],
    events: [{ title: 'Appointment', date: '2027-01-02', time: '', type: 'Personal' }],
    journal: [{ title: 'Private page', date: '2027-01-01', body: 'Keep this text.' }],
    transactions: [{ what: 'Savings', amount: 25, type: 'Saving' }],
    books: ['A book title'],
    settings: {
      modules: ['planner', 'journal'],
      setupComplete: true,
      healthNote: 'Private health note',
      vision: 'data:image/jpeg;base64,private-image-data',
    },
  };
}

test('migration plan preserves every existing record and separates private image data', () => {
  const source = legacyData();
  const serialized = JSON.stringify(source);
  const storage = createStorage({ [LEGACY_STORAGE_KEY]: serialized });
  const plan = prepareLegacyMigration({
    storage,
    userId: USER_ID,
    migrationId: MIGRATION_ID,
  });

  assert.equal(plan.recordCount, 5);
  assert.equal(plan.visionImageDataUrl, source.settings.vision);
  assert.deepEqual(plan.sourceData, source);
  assert.equal(storage.getItem(LEGACY_STORAGE_KEY), serialized);
  assert.equal(
    storage.getItem(`ritm-supabase-migration-v1:${USER_ID}`),
    null,
    'An explicitly provided ID does not alter browser storage',
  );
});

test('migration retries reuse a separately stored ID and never overwrite ritm-data', async () => {
  const serialized = JSON.stringify(legacyData());
  const storage = createStorage({ [LEGACY_STORAGE_KEY]: serialized });
  let attempts = 0;

  await assert.rejects(
    migrateLegacyData({
      storage,
      userId: USER_ID,
      importData: async () => {
        attempts += 1;
        throw new Error('offline');
      },
    }),
    /offline/,
  );

  const retryId = storage.getItem(`ritm-supabase-migration-v1:${USER_ID}`);
  assert.match(retryId, /^[0-9a-f-]{36}$/i);
  await migrateLegacyData({
    storage,
    userId: USER_ID,
    importData: async (plan) => {
      attempts += 1;
      assert.equal(plan.migrationId, retryId);
      return { migrationId: retryId, recordCount: 5 };
    },
  });

  assert.equal(attempts, 2);
  assert.equal(storage.getItem(LEGACY_STORAGE_KEY), serialized);
});

test('unverified import results fail while retaining the local source', async () => {
  const serialized = JSON.stringify(legacyData());
  const storage = createStorage({ [LEGACY_STORAGE_KEY]: serialized });

  await assert.rejects(
    migrateLegacyData({
      storage,
      userId: USER_ID,
      migrationId: MIGRATION_ID,
      importData: async () => ({ migrationId: MIGRATION_ID, recordCount: 4 }),
    }),
    /could not be verified/,
  );

  assert.equal(storage.getItem(LEGACY_STORAGE_KEY), serialized);
});

test('malformed local data fails before the cloud import handler runs', async () => {
  const storage = createStorage({ [LEGACY_STORAGE_KEY]: '{bad json' });
  let called = false;

  await assert.rejects(
    migrateLegacyData({
      storage,
      userId: USER_ID,
      migrationId: MIGRATION_ID,
      importData: async () => {
        called = true;
      },
    }),
    /not valid JSON/,
  );

  assert.equal(called, false);
  assert.equal(storage.getItem(LEGACY_STORAGE_KEY), '{bad json');
});

test('invalid collections and invalid vision values are rejected without changing local data', () => {
  const invalidCollection = createStorage({
    [LEGACY_STORAGE_KEY]: JSON.stringify({ tasks: 'not a list' }),
  });
  assert.throws(
    () => prepareLegacyMigration({ storage: invalidCollection, userId: USER_ID }),
    /not a list/,
  );
  assert.equal(invalidCollection.getItem(LEGACY_STORAGE_KEY), '{"tasks":"not a list"}');

  const invalidImage = createStorage({
    [LEGACY_STORAGE_KEY]: JSON.stringify({ settings: { vision: { image: true } } }),
  });
  assert.throws(
    () => prepareLegacyMigration({ storage: invalidImage, userId: USER_ID }),
    /image data is invalid/,
  );
});

test('a successful import reports local data retained and no saved planner is a no-op', async () => {
  const serialized = JSON.stringify(legacyData(), null, 2);
  const storage = createStorage({ [LEGACY_STORAGE_KEY]: serialized });
  const result = await migrateLegacyData({
    storage,
    userId: USER_ID,
    migrationId: MIGRATION_ID,
    importData: async () => ({ migrationId: MIGRATION_ID, recordCount: 5 }),
  });
  assert.equal(result.localDataRetained, true);
  assert.equal(storage.getItem(LEGACY_STORAGE_KEY), serialized);

  const empty = await migrateLegacyData({
    storage: createStorage(),
    userId: USER_ID,
    importData: async () => {
      assert.fail('No cloud call should occur without local data.');
    },
  });
  assert.deepEqual(empty, { status: 'no-local-data', localDataRetained: true });
});

test('a concurrent local edit is retained and migration is not reported as complete', async () => {
  const original = JSON.stringify(legacyData());
  const storage = createStorage({ [LEGACY_STORAGE_KEY]: original });

  await assert.rejects(
    migrateLegacyData({
      storage,
      userId: USER_ID,
      migrationId: MIGRATION_ID,
      importData: async () => {
        storage.setItem(LEGACY_STORAGE_KEY, JSON.stringify({ tasks: [{ text: 'new local task' }] }));
        return { migrationId: MIGRATION_ID, recordCount: 5 };
      },
    }),
    /changed during migration/,
  );
  assert.deepEqual(JSON.parse(storage.getItem(LEGACY_STORAGE_KEY)), {
    tasks: [{ text: 'new local task' }],
  });
});

test('database collections stay aligned with the current planner collections', () => {
  const appSource = fs.readFileSync(path.join(REPOSITORY_ROOT, 'index.html'), 'utf8');
  const migrationSource = fs.readFileSync(
    path.join(REPOSITORY_ROOT, 'supabase/migrations/20270101230000_database_foundation.sql'),
    'utf8',
  );
  const appArrayFields = appSource.match(/const arrayFields=\[([^\]]+)\]/)?.[1];
  const tableCollectionBlock = migrationSource.match(
    /collection text not null check \(collection in \(([\s\S]*?)\)\)/,
  )?.[1];
  const rpcCollectionBlock = migrationSource.match(/v_collections text\[\] := array\[([\s\S]*?)\];/)?.[1];

  assert.ok(appArrayFields);
  assert.ok(tableCollectionBlock);
  assert.ok(rpcCollectionBlock);
  const names = (value) => [...value.matchAll(/'([^']+)'/g)].map(([, name]) => name);
  assert.deepEqual(names(tableCollectionBlock), names(appArrayFields));
  assert.deepEqual(names(rpcCollectionBlock), names(appArrayFields));
});
