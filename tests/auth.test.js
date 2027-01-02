const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createAuthController, authErrorMessage, isConfigured } = require('../lib/auth.js');
const ROOT = path.join(__dirname, '..');

class Element {
  constructor(id = '') {
    this.id = id;
    this.value = '';
    this.textContent = '';
    this.dataset = {};
    this.disabled = false;
    this.handlers = {};
    this.classes = new Set();
    this.classList = {
      add: (name) => this.classes.add(name),
      remove: (name) => this.classes.delete(name),
      toggle: (name, force) => {
        const shouldAdd = force === undefined ? !this.classes.has(name) : force;
        if (shouldAdd) this.classes.add(name);
        else this.classes.delete(name);
        return shouldAdd;
      },
      contains: (name) => this.classes.has(name),
    };
  }

  addEventListener(name, callback) { this.handlers[name] = callback; }
  dispatch(name, event = {}) { return this.handlers[name]?.({ preventDefault() {}, ...event }); }
  querySelector(selector) {
    if (selector === 'button[type="submit"]') return this.submitButton;
    return null;
  }
  querySelectorAll(selector) {
    if (selector === 'input, button[type="submit"]') return [...(this.inputs || []), this.submitButton];
    return [];
  }
  reset() { for (const input of this.inputs || []) input.value = ''; }
}

function createFixture({ configured = true, onSignedIn, onSignedOut } = {}) {
  const ids = [
    'authScreen', 'plannerApp', 'bottomNav', 'logoutBtn', 'authMessage',
    'authUnavailable', 'authTitle', 'authDescription',
    'loginEmail', 'loginPassword', 'signupName', 'signupEmail', 'signupPassword',
    'forgotEmail', 'resetPassword', 'resetPasswordConfirm',
  ];
  const elements = new Map(ids.map((id) => [`#${id}`, new Element(id)]));
  const forms = {};
  for (const mode of ['login', 'signup', 'forgot', 'reset']) {
    const form = new Element(`${mode}Form`);
    form.inputs = [];
    form.submitButton = new Element(`${mode}Submit`);
    forms[mode] = form;
    elements.set(`#${mode}Form`, form);
  }
  for (const id of ['loginEmail', 'loginPassword', 'signupName', 'signupEmail', 'signupPassword', 'forgotEmail', 'resetPassword', 'resetPasswordConfirm']) {
    const element = elements.get(`#${id}`);
    const formName = id.startsWith('login') ? 'login'
      : id.startsWith('signup') ? 'signup'
        : id.startsWith('forgot') ? 'forgot' : 'reset';
    forms[formName].inputs.push(element);
  }
  const links = ['login', 'signup', 'forgot'].map((mode) => {
    const link = new Element(mode);
    link.dataset.authMode = mode;
    return link;
  });
  const document = {
    querySelector: (selector) => elements.get(selector) || null,
    querySelectorAll: (selector) => selector === '[data-auth-mode]' ? links : [],
  };
  const calls = [];
  let authStateListener;
  const client = {
    auth: {
      signUp: async (args) => { calls.push(['signUp', args]); return { error: null }; },
      signInWithPassword: async (args) => { calls.push(['signInWithPassword', args]); return { error: null }; },
      resetPasswordForEmail: async (email, options) => { calls.push(['resetPasswordForEmail', email, options]); return { error: null }; },
      updateUser: async (args) => { calls.push(['updateUser', args]); return { error: null }; },
      signOut: async (options) => { calls.push(['signOut', options]); return { error: null }; },
      onAuthStateChange: (listener) => {
        authStateListener = listener;
        return { data: { subscription: { unsubscribe() {} } } };
      },
    },
  };
  let clientOptions;
  const supabaseLibrary = {
    createClient: (url, key, options) => {
      calls.push(['createClient', url, key]);
      clientOptions = options;
      return client;
    },
  };
  const controller = createAuthController({
    supabaseLibrary,
    config: configured
      ? { url: 'https://project-id.supabase.co', publishableKey: 'sb_publishable_test' }
      : { url: 'YOUR_SUPABASE_URL', publishableKey: 'YOUR_SUPABASE_PUBLISHABLE_KEY' },
    document,
    location: { origin: 'https://studio.example', pathname: '/planner/' },
    onSignedIn,
    onSignedOut,
  });
  return { controller, calls, clientOptions: () => clientOptions, elements, forms, links, authStateListener: () => authStateListener };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('configuration accepts only an HTTPS project URL and a publishable key', () => {
  assert.equal(isConfigured({ url: 'https://project.supabase.co', publishableKey: 'sb_publishable_key' }), true);
  assert.equal(isConfigured({ url: 'http://example.com', publishableKey: 'sb_publishable_key' }), false);
  assert.equal(isConfigured({ url: 'https://project.supabase.co', publishableKey: 'not_a_publishable_key' }), false);

  const fixture = createFixture({ configured: false });
  assert.equal(fixture.controller.initialize(), false);
  assert.ok(fixture.elements.get('#authUnavailable').textContent.includes('not set up yet'));
  assert.ok(fixture.elements.get('#plannerApp').classList.contains('hidden'));
  assert.equal(fixture.calls.length, 0);
  fixture.links.find((link) => link.dataset.authMode === 'signup').dispatch('click');
  assert.equal(fixture.elements.get('#authTitle').textContent, 'Create your account');
  assert.equal(fixture.forms.signup.classList.contains('hidden'), false);
});

test('registration requests verified email, records a display name, and uses PKCE sessions', async () => {
  const fixture = createFixture();
  assert.equal(fixture.controller.initialize(), true);
  assert.equal(fixture.clientOptions().auth.flowType, 'pkce');
  assert.equal(fixture.clientOptions().auth.persistSession, true);

  fixture.links.find((link) => link.dataset.authMode === 'signup').dispatch('click');
  fixture.elements.get('#signupName').value = 'Studio Guest';
  fixture.elements.get('#signupEmail').value = 'guest@example.com';
  fixture.elements.get('#signupPassword').value = 'lovely-pass-123';
  fixture.forms.signup.dispatch('submit');
  await settle();

  const request = fixture.calls.find(([name]) => name === 'signUp')[1];
  assert.equal(request.email, 'guest@example.com');
  assert.equal(request.options.data.display_name, 'Studio Guest');
  assert.equal(request.options.emailRedirectTo, 'https://studio.example/planner/');
  assert.match(fixture.elements.get('#authMessage').textContent, /Check your email/);
});

test('login, recovery email, password confirmation, and logout call Supabase Auth', async () => {
  const fixture = createFixture();
  fixture.controller.initialize();
  fixture.elements.get('#loginEmail').value = 'guest@example.com';
  fixture.elements.get('#loginPassword').value = 'lovely-pass-123';
  fixture.forms.login.dispatch('submit');
  await settle();
  assert.deepEqual(fixture.calls.find(([name]) => name === 'signInWithPassword')[1], {
    email: 'guest@example.com', password: 'lovely-pass-123',
  });

  fixture.links.find((link) => link.dataset.authMode === 'forgot').dispatch('click');
  fixture.elements.get('#forgotEmail').value = 'guest@example.com';
  fixture.forms.forgot.dispatch('submit');
  await settle();
  const recovery = fixture.calls.find(([name]) => name === 'resetPasswordForEmail');
  assert.equal(recovery[1], 'guest@example.com');
  assert.equal(recovery[2].redirectTo, 'https://studio.example/planner/');

  fixture.controller.showMode('reset');
  fixture.elements.get('#resetPassword').value = 'new-lovely-pass-1';
  fixture.elements.get('#resetPasswordConfirm').value = 'different-password';
  fixture.forms.reset.dispatch('submit');
  assert.match(fixture.elements.get('#authMessage').textContent, /do not match/);
  assert.equal(fixture.calls.some(([name]) => name === 'updateUser'), false);

  fixture.elements.get('#resetPasswordConfirm').value = 'new-lovely-pass-1';
  fixture.forms.reset.dispatch('submit');
  await settle();
  assert.deepEqual(fixture.calls.find(([name]) => name === 'updateUser')[1], {
    password: 'new-lovely-pass-1',
  });
  assert.deepEqual(fixture.calls.find(([name]) => name === 'signOut')[1], { scope: 'local' });
  await fixture.elements.get('#logoutBtn').dispatch('click');
  assert.equal(fixture.calls.filter(([name]) => name === 'signOut').length, 2);
});

test('authenticated planner is revealed only after account data loads; sign-out clears it', async () => {
  let signedIn = 0;
  let signedOut = 0;
  const fixture = createFixture({
    onSignedIn: async () => { signedIn += 1; },
    onSignedOut: () => { signedOut += 1; },
  });
  fixture.controller.initialize();
  fixture.authStateListener()('SIGNED_IN', { user: { id: 'user-1' } });
  await settle();
  await settle();
  assert.equal(signedIn, 1);
  assert.equal(fixture.elements.get('#plannerApp').classList.contains('hidden'), false);
  assert.equal(fixture.elements.get('#authScreen').classList.contains('hidden'), true);

  fixture.authStateListener()('SIGNED_OUT', null);
  await settle();
  assert.equal(signedOut, 1);
  assert.equal(fixture.elements.get('#plannerApp').classList.contains('hidden'), true);
  assert.equal(fixture.elements.get('#authScreen').classList.contains('hidden'), false);
});

test('switching accounts hides the previous planner while the next account loads', async () => {
  let releaseSecondAccount;
  const fixture = createFixture({
    onSignedIn: async (user) => {
      if (user.id === 'second-account') {
        await new Promise((resolve) => { releaseSecondAccount = resolve; });
      }
    },
  });
  fixture.controller.initialize();
  fixture.authStateListener()('SIGNED_IN', { user: { id: 'first-account' } });
  await settle();
  await settle();
  assert.equal(fixture.elements.get('#plannerApp').classList.contains('hidden'), false);

  fixture.authStateListener()('SIGNED_IN', { user: { id: 'second-account' } });
  await settle();
  assert.equal(fixture.elements.get('#plannerApp').classList.contains('hidden'), true);
  releaseSecondAccount();
  await settle();
  await settle();
  assert.equal(fixture.elements.get('#plannerApp').classList.contains('hidden'), false);
});

test('a late error from an earlier account cannot replace the current sign-in state', async () => {
  let rejectFirst;
  const fixture = createFixture({
    onSignedIn: async (user) => {
      if (user.id === 'first-account') {
        await new Promise((_, reject) => { rejectFirst = reject; });
      }
    },
  });
  fixture.controller.initialize();
  fixture.authStateListener()('SIGNED_IN', { user: { id: 'first-account' } });
  await settle();
  fixture.authStateListener()('SIGNED_IN', { user: { id: 'second-account' } });
  await settle();
  await settle();
  assert.equal(fixture.elements.get('#plannerApp').classList.contains('hidden'), false);
  rejectFirst(new Error('late first-account error'));
  await settle();
  assert.equal(fixture.elements.get('#plannerApp').classList.contains('hidden'), false);
  assert.notEqual(fixture.elements.get('#authMessage').textContent, 'late first-account error');
});

test('expired sessions return to sign-in and show a useful status', async () => {
  const fixture = createFixture({ onSignedIn: async () => {} });
  fixture.controller.initialize();
  fixture.authStateListener()('SIGNED_IN', { user: { id: 'expired-user' } });
  await settle();
  await settle();
  fixture.authStateListener()('SIGNED_OUT', null);
  await settle();
  assert.equal(fixture.elements.get('#plannerApp').classList.contains('hidden'), true);
  assert.match(fixture.elements.get('#authMessage').textContent, /session ended/i);
  assert.equal(fixture.elements.get('#authMessage').dataset.state, 'error');
});

test('password recovery sessions open reset mode without revealing the planner', async () => {
  let cleared = 0;
  const fixture = createFixture({ onSignedOut: () => { cleared += 1; } });
  fixture.controller.initialize();
  fixture.authStateListener()('PASSWORD_RECOVERY', { user: { id: 'reset-user' } });
  await settle();
  assert.equal(fixture.forms.reset.classList.contains('hidden'), false);
  assert.match(fixture.elements.get('#authTitle').textContent, /new password/i);
  assert.match(fixture.elements.get('#authMessage').textContent, /reset link is ready/i);
  assert.equal(fixture.elements.get('#plannerApp').classList.contains('hidden'), true);
  assert.equal(cleared, 1);
});

test('authentication errors are translated into useful, non-technical messages', () => {
  assert.match(authErrorMessage(new Error('Invalid login credentials')), /do not match/);
  assert.match(authErrorMessage(new Error('Email not confirmed')), /verify your email/);
  assert.match(authErrorMessage(new Error('Internal database detail')), /check your details/);
});

test('root and GitHub Pages authentication files and setup instructions stay synchronized', () => {
  for (const [rootPath, pagesPath] of [
    ['index.html', 'docs/index.html'],
    ['sw.js', 'docs/sw.js'],
    ['lib/auth.js', 'docs/lib/auth.js'],
    ['supabase-config.js', 'docs/supabase-config.js'],
    ['PHASE-3-2-AUTHENTICATION.md', 'docs/phase-3-2-authentication.md'],
    ['PHASE-3-3-AI-ARCHITECTURE.md', 'docs/phase-3-3-ai-architecture.md'],
  ]) {
    assert.equal(
      fs.readFileSync(path.join(ROOT, rootPath), 'utf8'),
      fs.readFileSync(path.join(ROOT, pagesPath), 'utf8'),
      `${rootPath} must match ${pagesPath}`,
    );
  }
});
