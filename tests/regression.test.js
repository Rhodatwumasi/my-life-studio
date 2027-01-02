const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

class Element {
  constructor(id = '') {
    this.id = id;
    this.value = '';
    this.textContent = '';
    this.innerHTML = '';
    this.children = [];
    this.attributes = {};
    this.style = { values: {}, setProperty(name, value) { this.values[name] = value; } };
    this.classList = {
      add() {},
      remove() {},
      toggle() {},
    };
    this.labels = [];
  }

  append(element) { this.children.push(element); }
  addEventListener(name, callback) { this[`on${name}`] = callback; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  select() {}
  remove() {}
}

function createApp(savedData = {}) {
  const elements = new Map();
  const getElement = (selector) => {
    const id = selector.startsWith('#') ? selector.slice(1) : selector;
    if (!elements.has(id)) elements.set(id, new Element(id));
    return elements.get(id);
  };
  const document = {
    body: new Element('body'),
    documentElement: new Element('html'),
    createElement: (tag) => new Element(tag),
    querySelector: getElement,
    querySelectorAll: () => [],
    execCommand: () => false,
  };
  elements.set('html', document.documentElement);
  document.querySelector('meta[name="theme-color"]');

  const persisted = new Map([['ritm-data', JSON.stringify({
    name: 'Existing name',
    avatar: '🌷',
    theme: 'rose',
    goals: [{ text: 'Keep my goal', date: '', progress: 35 }],
    events: [],
    transactions: [],
    ...savedData,
    settings: {
      modules: ['planner', 'goals', 'finance', 'wellness', 'meals', 'journal', 'content', 'life'],
      setupComplete: true,
      ...(savedData.settings || {}),
    },
  })]]);
  const localStorage = {
    getItem: (key) => persisted.get(key) ?? null,
    setItem: (key, value) => persisted.set(key, value),
  };
  const navigator = { clipboard: { writeText: async () => {} } };
  const context = vm.createContext({
    document,
    localStorage,
    navigator,
    location: { protocol: 'file:' },
    console: { error() {} },
    setTimeout() {},
    clearTimeout() {},
    URL,
  });
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    vm.runInContext(script, context);
  }
  vm.runInContext(`data = normalizeData(JSON.parse(localStorage.getItem("ritm-data")));
  savedSnapshot = JSON.stringify(data);
  authController = {
    getClient: () => ({ from: () => ({ update: () => ({ eq: async () => ({ error: null }) }) }) })
  };
  activeUserId = "test-user"; nav(); render()`, context);
  return { context, elements, persisted, navigator };
}

test('calendar navigates months and opens an appointment for the selected date', () => {
  const { context, elements } = createApp();
  vm.runInContext('calendarCursor = new Date(2026, 11, 1)', context);
  assert.match(vm.runInContext('calendarHtml()', context), /December 2026/);
  vm.runInContext('changeCalendarMonth(1)', context);
  assert.match(vm.runInContext('calendarHtml()', context), /January 2027/);

  vm.runInContext('pickDate("2027-01-14")', context);
  assert.equal(elements.get('appointmentDate').value, '2027-01-14');
  assert.equal(elements.get('appointmentDialog').open, true);
});

test('appointments can be created and edited without replacing saved goals', () => {
  const { context, persisted } = createApp();
  context.crypto = { randomUUID: () => 'appointment-record-id' };
  const set = (id, value) => { vm.runInContext(`document.querySelector("#${id}").value = ${JSON.stringify(value)}`, context); };
  set('appointmentTitle', 'Dentist');
  set('appointmentDate', '2027-02-02');
  set('appointmentTime', '10:30');
  set('appointmentType', 'Personal');
  vm.runInContext('saveAppointment({ preventDefault() {} })', context);
  set('appointmentTitle', 'Dentist follow-up');
  vm.runInContext('openAppointmentForm(null, 0)', context);
  set('appointmentTitle', 'Dentist follow-up');
  set('appointmentDate', '2027-02-03');
  vm.runInContext('saveAppointment({ preventDefault() {} })', context);

  const saved = JSON.parse(persisted.get('ritm-data'));
  assert.equal(saved.events.length, 1);
  assert.equal(saved.events[0]._cloudKey, 'events:appointment-record-id');
  assert.equal(saved.events[0].title, 'Dentist follow-up');
  assert.equal(saved.events[0].date, '2027-02-03');
  assert.equal(saved.goals[0].text, 'Keep my goal');
});

test('new signed-in records receive unique cloud keys independent of array position', () => {
  const { context } = createApp();
  let nextId = 0;
  context.crypto = { randomUUID: () => `record-${++nextId}` };
  const keys = JSON.parse(vm.runInContext(`JSON.stringify([
    newCloudRecord('tasks', { text: 'First' })._cloudKey,
    newCloudRecord('tasks', { text: 'Second' })._cloudKey,
  ])`, context));

  assert.deepEqual(keys, ['tasks:record-1', 'tasks:record-2']);
});

test('deleting a cloud-backed record stores its tombstone before local removal', () => {
  const { context, persisted } = createApp({
    tasks: [{ _cloudKey: 'tasks:stable-id', text: 'Remove this entry', when: '', cat: 'Personal', done: false }],
  });
  context.MyLifeCloudSync = {
    recordKey: (collection, index, item) => item._cloudKey || `${collection}:${index}`,
  };
  vm.runInContext('del("tasks", 0)', context);

  const saved = JSON.parse(persisted.get('ritm-data'));
  assert.deepEqual(saved.tasks, []);
  assert.deepEqual(saved.settings.cloudDeletedKeys, [{
    collection: 'tasks',
    key: 'tasks:stable-id',
  }]);
});

test('sync conflict controls apply either the device or cloud copy', async () => {
  const cloudSync = require('../lib/cloud-sync.js');
  const cloudChoice = createApp({
    tasks: [{ _cloudKey: 'tasks:stable-id', text: 'Device version', when: '', cat: 'Personal', done: false }],
  });
  cloudChoice.context.MyLifeCloudSync = cloudSync;
  cloudChoice.context.activeUserId = null;
  vm.runInContext(`data.settings.syncConflicts = [{
    collection: 'tasks',
    key: 'tasks:stable-id',
    local: { _cloudKey: 'tasks:stable-id', text: 'Device version', when: '', cat: 'Personal', done: false },
    cloud: { _cloudKey: 'tasks:stable-id', text: 'Cloud version', when: '', cat: 'Personal', done: false },
  }]`, cloudChoice.context);
  await vm.runInContext('resolveSyncConflict(0, "cloud")', cloudChoice.context);
  assert.equal(vm.runInContext('data.tasks[0].text', cloudChoice.context), 'Cloud version');
  assert.deepEqual(JSON.parse(cloudChoice.persisted.get('ritm-data')).settings.syncConflicts, []);

  const localChoice = createApp({
    tasks: [{ _cloudKey: 'tasks:stable-id', text: 'Device version', when: '', cat: 'Personal', done: false }],
  });
  localChoice.context.activeUserId = null;
  vm.runInContext(`data.settings.syncConflicts = [{
    collection: 'tasks',
    key: 'tasks:stable-id',
    local: { _cloudKey: 'tasks:stable-id', text: 'Device version', when: '', cat: 'Personal', done: false },
    cloud: { _cloudKey: 'tasks:stable-id', text: 'Cloud version', when: '', cat: 'Personal', done: false },
  }]`, localChoice.context);
  await vm.runInContext('resolveSyncConflict(0, "local")', localChoice.context);
  assert.deepEqual(JSON.parse(localChoice.persisted.get('ritm-data')).settings.cloudPreferLocal, [{
    collection: 'tasks',
    key: 'tasks:stable-id',
  }]);
});

test('financial summaries retain existing expense and debt calculation semantics', () => {
  const { context } = createApp();
  const result = JSON.parse(vm.runInContext(`JSON.stringify(financeSummary([
    { type: 'Income', amount: 1000 },
    { type: 'Expense', amount: 200 },
    { type: 'Saving', amount: 150 },
    { type: 'Debt payment', amount: 100 },
  ]))`, context));
  assert.deepEqual(result, {
    income: 1000, expenses: 200, debtPayments: 100, savings: 150,
    outflows: 300, remaining: 700,
  });
});

test('clipboard feedback reflects copy success and failure', async () => {
  const { context, navigator } = createApp();
  assert.equal(await vm.runInContext('copyText("hello")', context), true);
  navigator.clipboard.writeText = async () => { throw new Error('denied'); };
  assert.equal(await vm.runInContext('copyText("hello")', context), false);
  const statuses = vm.runInContext('document.body.children.map(item => item.textContent)', context);
  assert.ok(statuses.includes('Copied to clipboard.'));
  assert.ok(statuses.includes('Copy failed. Select and copy the text manually.'));
});

test('theme changes update application color tokens and preserve user settings', async () => {
  const { context, elements, persisted } = createApp({
    settings: { vision: 'data:image/jpeg;base64,existing-board' },
  });
  await vm.runInContext('setTheme("forest")', context);
  assert.equal(elements.get('html').style.values['--wine'], '#31584b');
  assert.equal(JSON.parse(persisted.get('ritm-data')).settings.vision, 'data:image/jpeg;base64,existing-board');
  assert.equal(vm.runInContext('data.theme', context), 'forest');
});

test('legacy planner data stays with the first account and other accounts get separate local storage', async () => {
  const { context, persisted } = createApp();
  const original = persisted.get('ritm-data');
  const makeClient = (userId) => ({
    from(table) {
      assert.equal(table, 'profiles');
      return {
        select() {
          return {
            eq() {
              return { single: async () => ({
                data: { id: userId, display_name: null, avatar: null, theme: null },
                error: null,
              }) };
            },
          };
        },
        update() {
          return { eq: async () => ({ error: null }) };
        },
      };
    },
  });

  context.testClient = makeClient('first-account');
  vm.runInContext('authController = { getClient: () => testClient }', context);
  await vm.runInContext(`activatePlannerForUser({
    id: 'first-account', email: 'first@example.com', user_metadata: {}
  }, testClient)`, context);
  assert.equal(persisted.get('ritm-data-owner'), 'first-account');
  assert.equal(vm.runInContext('data.goals[0].text', context), 'Keep my goal');

  vm.runInContext('clearPlannerForSignOut()', context);
  context.testClient = makeClient('second-account');
  await vm.runInContext(`activatePlannerForUser({
    id: 'second-account', email: 'second@example.com', user_metadata: {}
  }, testClient)`, context);
  assert.equal(vm.runInContext('data.goals.length', context), 0);
  vm.runInContext('data.tasks.push({text:"Private second-account task",when:"",cat:"Personal",done:false}); save()', context);
  assert.equal(persisted.get('ritm-data'), original);
  assert.match(persisted.get('ritm-data:second-account'), /Private second-account task/);
});

test('legacy migration is confirmed only after the imported snapshot exists', async () => {
  const { context, persisted } = createApp();
  const migrationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  persisted.set(`ritm-supabase-migration-v1:test-user`, migrationId);
  persisted.set('ritm-data', JSON.stringify({ tasks: [{ text: 'Keep local source' }] }));
  context.MyLifeCloudSync = {
    migrateLegacyData: async ({ migrationId: receivedId, sourceData }) => {
      assert.equal(receivedId, migrationId);
      assert.equal(sourceData.tasks[0].text, 'Keep local source');
    },
  };
  context.migrationClient = {
    from(table) {
      if (table === 'legacy_migrations') {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
      }
      return { select: () => ({ eq: () => ({ limit: async () => ({ data: [], error: null }) }) }) };
    },
  };

  const imported = await vm.runInContext(
    'migrateLegacySourceIfNeeded({ id: "test-user" }, migrationClient)',
    context,
  );
  assert.equal(imported, true);
  assert.match(persisted.get('ritm-data'), /Keep local source/);
});

test('private migration snapshot confirmation runs only after a successful sync', async () => {
  const { context, persisted } = createApp();
  const migrationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  persisted.set(`ritm-supabase-migration-v1:test-user`, migrationId);
  const calls = [];
  context.confirmationClient = {
    rpc: async (...args) => {
      calls.push(args);
      return { data: true, error: null };
    },
  };

  assert.equal(await vm.runInContext(
    'confirmLegacyMigrationAfterSync(confirmationClient, "test-user", true, { state: "offline" })',
    context,
  ), false);
  assert.equal(await vm.runInContext(
    'confirmLegacyMigrationAfterSync(confirmationClient, "test-user", true, { state: "conflicts" })',
    context,
  ), false);
  assert.equal(calls.length, 0);

  assert.equal(await vm.runInContext(
    'confirmLegacyMigrationAfterSync(confirmationClient, "test-user", true, { state: "synced" })',
    context,
  ), true);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [[
    'confirm_legacy_planner_migration',
    { p_migration_id: migrationId },
  ]]);
});

test('a later successful cloud sync confirms a pending migration snapshot', async () => {
  const { context, persisted } = createApp();
  const migrationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  persisted.set('ritm-supabase-migration-v1:test-user', migrationId);
  const calls = [];
  const syncStates = ['offline', 'synced'];
  context.testClient = {
    rpc: async (...args) => {
      calls.push(args);
      return { data: true, error: null };
    },
  };
  context.MyLifeCloudSync = {
    runSync: async ({ localData }) => ({
      state: syncStates.shift(),
      data: localData,
      conflicts: [],
    }),
  };
  vm.runInContext(
    'activeUserId = "test-user"; authController = { getClient: () => testClient }; pendingLegacyMigrationUserId = "test-user"',
    context,
  );

  await vm.runInContext('runCloudSync()', context);
  assert.equal(calls.length, 0);
  await vm.runInContext('runCloudSync()', context);

  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [[
    'confirm_legacy_planner_migration',
    { p_migration_id: migrationId },
  ]]);
  assert.equal(vm.runInContext('pendingLegacyMigrationUserId', context), null);
});

test('finance, wellness, faith, journal and planner sections keep their existing controls', () => {
  const { context } = createApp({
    transactions: [{ what: 'Groceries', amount: 25, type: 'Expense' }],
    bible: [{ passage: 'Psalm 23', date: '2027-01-02', thought: 'Comfort' }],
    journal: [{ title: 'A new beginning', date: '2027-01-02', body: 'Today felt hopeful.' }],
    events: [{ title: 'Study group', date: '2027-01-03', time: '10:00', type: 'School' }],
  });
  const views = JSON.parse(vm.runInContext(`JSON.stringify({
    finance: finance(), wellness: wellness(), faith: faith(), journal: journal(), planner: planner()
  })`, context));
  assert.match(views.finance, /Groceries/);
  assert.match(views.wellness, /Water tracker/);
  assert.match(views.faith, /Psalm 23/);
  assert.match(views.journal, /A new beginning/);
  assert.match(views.planner, /Study group/);
});

test('AI data permissions default off and save to the signed-in profile preferences', async () => {
  const { context } = createApp();
  const updates = [];
  context.testClient = {
    from: (table) => {
      assert.equal(table, 'profiles');
      return {
        update: (changes) => ({
          eq: async (_column, userId) => {
            assert.equal(userId, 'test-user');
            updates.push(changes);
            return { error: null };
          },
        }),
      };
    },
  };
  vm.runInContext(`authController = { getClient: () => testClient };
  authProfile = { email: 'person@example.com', preferences: { keepExisting: true } }`, context);
  const privacyCard = vm.runInContext('aiPrivacySettings()', context);
  assert.match(privacyCard, /Nothing is sent to an AI provider/);
  assert.match(privacyCard, /journal entries/);
  assert.doesNotMatch(privacyCard, /type="checkbox" checked/);

  await vm.runInContext('setAiConsent("journal", true)', context);
  assert.equal(updates.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(updates[0].preferences)), {
    keepExisting: true,
    aiCompanionConsent: { journal: true },
  });
});

test('sign-out removes previous account labels and sensitive form contents from the page', () => {
  const { context, elements } = createApp();
  vm.runInContext(`data.name='Previous account';activeUserId='previous-user';
  document.querySelector('#welcomeName').value='Previous account';
  document.querySelector('#appointmentTitle').value='Private appointment';
  document.querySelector('#view').textContent='Private journal entry'`, context);
  vm.runInContext('clearPlannerForSignOut()', context);
  assert.equal(elements.get('sideName').textContent, 'Your name');
  assert.equal(elements.get('welcomeName').value, '');
  assert.equal(elements.get('appointmentTitle').value, '');
  assert.equal(elements.get('view').textContent, '');
  assert.equal(vm.runInContext('activeUserId', context), null);
});

test('active section navigation exposes its current state', () => {
  const { context, elements } = createApp();
  elements.get('sideNav').children = [];
  vm.runInContext('current = "goals"; nav()', context);
  const active = elements.get('sideNav').children.find(button => button.attributes['aria-current'] === 'page');
  assert.ok(active);
  assert.match(active.innerHTML, /Goals &amp; vision|Goals & vision/);
});

test('vision-board uploads reject oversized source images before decoding', async () => {
  const { context } = createApp();
  await assert.rejects(
    vm.runInContext('compressVisionImage({ type: "image/png", size: 21 * 1024 * 1024 })', context),
    /20 MB/,
  );
});
