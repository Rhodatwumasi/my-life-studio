const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createAiCompanionHandler } = require('../lib/ai-companion.mjs');
const ROOT = path.join(__dirname, '..');

const userId = '11111111-1111-4111-8111-111111111111';
const allowedOrigin = 'https://studio.example';
const requestBody = {
  message: 'Help me plan tomorrow.',
  dataScopes: ['schedule'],
  confirmProviderProcessing: true,
};

function createHarness({
  authorization = 'Bearer valid-access-token',
  origin = allowedOrigin,
  preferences = { aiCompanionConsent: { schedule: true } },
  records = [{ collection: 'tasks', payload: { text: 'Study' }, position: 0 }],
  providerEnv = true,
  providerResult = { choices: [{ message: { content: 'A helpful plan.' } }] },
  providerFailure = false,
} = {}) {
  const calls = { db: [], provider: [] };
  const envValues = {
    AI_ALLOWED_ORIGIN: allowedOrigin,
    SUPABASE_URL: 'https://project.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    AI_PROVIDER_CHAT_COMPLETIONS_URL: 'https://provider.example/v1/chat/completions',
    AI_PROVIDER_API_KEY: 'server-only-secret',
    AI_PROVIDER_MODEL: 'approved-model',
  };
  if (!providerEnv) {
    delete envValues.AI_PROVIDER_CHAT_COMPLETIONS_URL;
    delete envValues.AI_PROVIDER_API_KEY;
    delete envValues.AI_PROVIDER_MODEL;
  }
  const env = { get: (name) => envValues[name] };
  const createUserClient = (url, key, token) => {
    calls.db.push(['createClient', url, key, token]);
    return {
      auth: {
        getUser: async (receivedToken) => {
          calls.db.push(['getUser', receivedToken]);
          return { data: { user: { id: userId } }, error: null };
        },
      },
      from(table) {
        calls.db.push(['from', table]);
        const query = {
          select(columns) {
            calls.db.push(['select', columns]);
            return query;
          },
          eq(column, value) {
            calls.db.push(['eq', column, value]);
            if (column === 'is_deleted') query.excludeDeleted = value === false;
            return query;
          },
          single: async () => ({ data: { preferences }, error: null }),
          in(inColumn, values) {
            calls.db.push(['in', inColumn, values]);
            query.filteredRecords = records.filter((record) => (
              values.includes(record.collection) && (!query.excludeDeleted || record.is_deleted !== true)
            ));
            return query;
          },
          order(orderColumn) {
            calls.db.push(['order', orderColumn]);
            return query;
          },
          limit: async (limit) => {
            calls.db.push(['limit', limit]);
            return { data: (query.filteredRecords || []).slice(0, limit), error: null };
          },
        };
        return query;
      },
    };
  };
  const fetchImpl = async (...args) => {
    calls.provider.push(args);
    if (providerFailure) throw new Error('provider contains sensitive diagnostics');
    return new Response(JSON.stringify(providerResult), { status: 200 });
  };
  const handler = createAiCompanionHandler({ env, createUserClient, fetchImpl });
  const request = (body = requestBody) => new Request('https://function.example/ai-companion', {
    method: 'POST',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      ...(authorization ? { Authorization: authorization } : {}),
    },
    body: JSON.stringify(body),
  });
  return { calls, envValues, handler, request };
}

test('AI endpoint requires allowed origin, authentication and explicit provider-processing consent', async () => {
  const missingAuth = createHarness({ authorization: '' });
  assert.equal((await missingAuth.handler(missingAuth.request())).status, 401);
  assert.equal(missingAuth.calls.provider.length, 0);

  const wrongOrigin = createHarness({ origin: 'https://attacker.example' });
  assert.equal((await wrongOrigin.handler(wrongOrigin.request())).status, 403);
  assert.equal(wrongOrigin.calls.db.length, 0);

  const noConfirmation = createHarness();
  assert.equal((await noConfirmation.handler(noConfirmation.request({
    ...requestBody, confirmProviderProcessing: false,
  }))).status, 400);
  assert.equal(noConfirmation.calls.provider.length, 0);
});

test('AI endpoint requires saved consent for every requested data category', async () => {
  const denied = createHarness({
    preferences: { aiCompanionConsent: { schedule: true, journal: false } },
  });
  const response = await denied.handler(denied.request({
    ...requestBody, dataScopes: ['schedule', 'journal'],
  }));
  assert.equal(response.status, 403);
  assert.equal(denied.calls.provider.length, 0);
  assert.equal(denied.calls.db.some((entry) => entry[0] === 'from' && entry[1] === 'planner_records'), false);

  const invalidScope = createHarness();
  assert.equal((await invalidScope.handler(invalidScope.request({
    ...requestBody, dataScopes: ['account-passwords'],
  }))).status, 400);
});

test('AI request loads only this user’s approved collections and never puts provider keys in its response', async () => {
  const harness = createHarness({
    preferences: { aiCompanionConsent: { schedule: true, finance: false } },
    records: [
      { collection: 'tasks', payload: { text: 'Study' }, position: 0 },
      { collection: 'transactions', payload: { what: 'Private purchase', amount: 40 }, position: 1 },
    ],
  });
  const response = await harness.handler(harness.request());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: 'A helpful plan.' });

  const ownerFilters = harness.calls.db.filter((entry) => entry[0] === 'eq' && entry[1] === 'user_id');
  assert.deepEqual(ownerFilters, [['eq', 'user_id', userId]]);
  assert.ok(harness.calls.db.some((entry) => entry[0] === 'eq' && entry[1] === 'is_deleted' && entry[2] === false));
  const collectionFilter = harness.calls.db.find((entry) => entry[0] === 'in');
  assert.deepEqual(collectionFilter, ['in', 'collection', ['tasks', 'events', 'goals']]);

  const [url, options] = harness.calls.provider[0];
  assert.equal(url, 'https://provider.example/v1/chat/completions');
  assert.equal(options.headers.Authorization, 'Bearer server-only-secret');
  assert.equal(options.redirect, 'error');
  const sent = JSON.parse(options.body);
  assert.deepEqual(JSON.parse(sent.messages[1].content), {
    message: 'Help me plan tomorrow.',
    permittedPlannerRecords: [{ collection: 'tasks', payload: { text: 'Study' }, position: 0 }],
  });
  assert.equal(JSON.stringify({ reply: 'A helpful plan.' }).includes('server-only-secret'), false);
});

test('AI context excludes tombstoned planner records', async () => {
  const harness = createHarness({
    records: [
      { collection: 'journal', payload: { title: 'Current note' }, position: 0 },
      { collection: 'journal', payload: { title: 'Deleted note' }, position: 1, is_deleted: true },
    ],
    preferences: { aiCompanionConsent: { journal: true } },
  });
  const response = await harness.handler(harness.request({
    message: 'Summarize my journal.',
    dataScopes: ['journal'],
    confirmProviderProcessing: true,
  }));
  assert.equal(response.status, 200);
  const providerBody = JSON.parse(harness.calls.provider[0][1].body);
  const sent = JSON.parse(providerBody.messages[1].content);
  assert.deepEqual(sent.permittedPlannerRecords, [{
    collection: 'journal',
    payload: { title: 'Current note' },
    position: 0,
  }]);
});

test('AI endpoint does not call an unconfigured provider and constrains payload sizes', async () => {
  const missingProvider = createHarness({ providerEnv: false });
  assert.equal((await missingProvider.handler(missingProvider.request())).status, 503);
  assert.equal(missingProvider.calls.provider.length, 0);

  const tooLong = createHarness();
  assert.equal((await tooLong.handler(tooLong.request({
    ...requestBody, message: 'x'.repeat(4001),
  }))).status, 400);
  assert.equal(tooLong.calls.provider.length, 0);

  const redirectUrl = createHarness();
  redirectUrl.envValues.AI_PROVIDER_CHAT_COMPLETIONS_URL = 'http://provider.example/chat';
  assert.equal((await redirectUrl.handler(redirectUrl.request())).status, 503);
  assert.equal(redirectUrl.calls.provider.length, 0);
});

test('AI endpoint returns a generic error when the provider fails', async () => {
  const harness = createHarness({ providerFailure: true });
  const response = await harness.handler(harness.request());
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: 'The assistant service is temporarily unavailable. Please try again later.',
  });
});

test('Edge Function requires JWT verification and uses only the user-scoped publishable client', () => {
  const config = fs.readFileSync(path.join(ROOT, 'supabase/config.toml'), 'utf8');
  const entrypoint = fs.readFileSync(path.join(ROOT, 'supabase/functions/ai-companion/index.ts'), 'utf8');
  const handler = fs.readFileSync(path.join(ROOT, 'lib/ai-companion.mjs'), 'utf8');
  assert.match(config, /\[functions\.ai-companion\]\s+verify_jwt = true/);
  assert.match(handler, /SUPABASE_PUBLISHABLE_KEY/);
  assert.match(entrypoint, /Authorization: `Bearer \$\{accessToken\}`/);
  assert.doesNotMatch(`${entrypoint}\n${handler}`, /SERVICE_ROLE|service_role/i);
});
