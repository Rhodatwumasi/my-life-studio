(function attachAuthLibrary(root, factory) {
  const library = factory();
  if (typeof module === 'object' && module.exports) module.exports = library;
  else root.MyLifeAuth = library;
}(globalThis, function createAuthLibrary() {
  const MODES = ['login', 'signup', 'forgot', 'reset'];

  function authErrorMessage(error) {
    const message = String(error?.message || '').toLowerCase();
    if (message.includes('invalid login credentials')) return 'That email and password do not match. Please try again.';
    if (message.includes('email not confirmed')) return 'Please verify your email using the link we sent before signing in.';
    if (message.includes('user already registered')) return 'An account already uses this email. Try signing in instead.';
    if (message.includes('password should be at least')) return 'Choose a longer password and try again.';
    if (message.includes('rate limit')) return 'Too many attempts were made. Please wait a little while and try again.';
    if (message.includes('network') || message.includes('fetch')) return 'We could not reach the sign-in service. Check your internet connection and try again.';
    return 'We could not complete that request. Please check your details and try again.';
  }

  function isConfigured(config) {
    if (!config || typeof config.url !== 'string' || typeof config.publishableKey !== 'string') return false;
    if (!config.url.trim() || !config.publishableKey.startsWith('sb_publishable_')) return false;
    try {
      const url = new URL(config.url);
      const cleanUrl = !url.username && !url.password && url.pathname === '/'
        && !url.search && !url.hash;
      return cleanUrl && (url.protocol === 'https:' || (
        url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
      ));
    } catch {
      return false;
    }
  }

  function createAuthController({
    supabaseLibrary,
    config,
    document,
    location,
    onSignedIn = async () => {},
    onSignedOut = () => {},
    onError = () => {},
  }) {
    const screen = document.querySelector('#authScreen');
    const app = document.querySelector('#plannerApp');
    const bottomNav = document.querySelector('#bottomNav');
    const logoutButton = document.querySelector('#logoutBtn');
    const forms = Object.fromEntries(MODES.map((mode) => [mode, document.querySelector(`#${mode}Form`)]));
    const message = document.querySelector('#authMessage');
    const unavailable = document.querySelector('#authUnavailable');
    const title = document.querySelector('#authTitle');
    const description = document.querySelector('#authDescription');
    let client = null;
    let user = null;
    let readyUserId = null;
    let logoutPending = false;
    let eventSequence = 0;
    let subscription = null;

    function setMessage(text, kind = 'success') {
      message.textContent = text;
      message.dataset.state = kind;
      message.classList.toggle('error', kind === 'error');
      message.classList.toggle('success', kind === 'success');
    }

    function showMode(mode) {
      const selected = MODES.includes(mode) ? mode : 'login';
      for (const [name, form] of Object.entries(forms)) form.classList.toggle('hidden', name !== selected);
      title.textContent = {
        login: 'Welcome back',
        signup: 'Create your account',
        forgot: 'A fresh start',
        reset: 'Choose a new password',
      }[selected];
      description.textContent = {
        login: 'Sign in to return to your personal life collection.',
        signup: 'A beautiful space for your plans, goals and everyday life.',
        forgot: 'We will email you a private link to reset your password.',
        reset: 'Choose a new password for your My Life Studio account.',
      }[selected];
      if (selected !== 'reset') message.textContent = '';
      document.querySelectorAll('[data-auth-mode]').forEach((button) => {
        button.classList.toggle('hidden', button.dataset.authMode === selected);
      });
    }

    function showSignedOut() {
      screen.classList.remove('hidden');
      app.classList.add('hidden');
      bottomNav.classList.add('hidden');
      logoutButton.classList.add('hidden');
    }

    function showSignedIn() {
      screen.classList.add('hidden');
      app.classList.remove('hidden');
      bottomNav.classList.remove('hidden');
      logoutButton.classList.remove('hidden');
    }

    function disableForms(disabled) {
      for (const form of Object.values(forms)) {
        form.querySelectorAll('input, button[type="submit"]').forEach((control) => {
          control.disabled = disabled;
        });
      }
    }

    async function handleSession(event, session, sequence) {
      if (sequence !== eventSequence) return;
      if (!session?.user) {
        const sessionEnded = Boolean(readyUserId || user);
        const expectedLogout = logoutPending;
        user = null;
        readyUserId = null;
        logoutPending = false;
        showSignedOut();
        onSignedOut();
        if (sessionEnded && !expectedLogout) {
          setMessage('Your session ended. Please sign in again.', 'error');
        }
        return;
      }

      if (event === 'PASSWORD_RECOVERY') {
        user = session.user;
        readyUserId = null;
        showSignedOut();
        onSignedOut();
        showMode('reset');
        setMessage('Your secure reset link is ready. Choose a new password below.', 'success');
        return;
      }
      if (readyUserId === session.user.id) return;
      if (readyUserId && readyUserId !== session.user.id) {
        readyUserId = null;
        showSignedOut();
        onSignedOut();
      } else {
        showSignedOut();
      }
      user = session.user;
      setMessage('Opening your private planner…', 'success');

      try {
        await onSignedIn(user, client, () => sequence === eventSequence);
        if (sequence === eventSequence) {
          readyUserId = user.id;
          message.textContent = '';
          showSignedIn();
        }
      } catch (error) {
        if (sequence !== eventSequence) return;
        showSignedOut();
        setMessage(error?.message || 'Your account could not be opened. Please try again.', 'error');
      }
    }

    async function submit(form, request, successText, loadingText) {
      const button = form.querySelector('button[type="submit"]');
      button.disabled = true;
      setMessage(loadingText, 'success');
      try {
        const { error } = await request();
        if (error) throw error;
        setMessage(successText, 'success');
        form.reset();
      } catch (error) {
        setMessage(authErrorMessage(error), 'error');
      } finally {
        button.disabled = false;
      }
    }

    function redirectUrl() {
      return `${location.origin}${location.pathname}`;
    }

    function initialize() {
      showSignedOut();
      showMode('login');
      for (const button of document.querySelectorAll('[data-auth-mode]')) {
        button.addEventListener('click', () => showMode(button.dataset.authMode));
      }
      if (!isConfigured(config)) {
        unavailable.textContent = 'Sign-in is not set up yet. A project administrator must add the Supabase project URL and publishable key to supabase-config.js. Your saved planner data has not been changed.';
        unavailable.classList.remove('hidden');
        disableForms(true);
        return false;
      }
      if (!supabaseLibrary || typeof supabaseLibrary.createClient !== 'function') {
        unavailable.textContent = 'The sign-in service could not be loaded. Check your internet connection and refresh this page.';
        unavailable.classList.remove('hidden');
        disableForms(true);
        return false;
      }
      unavailable.classList.add('hidden');
      client = supabaseLibrary.createClient(config.url, config.publishableKey, {
        auth: {
          flowType: 'pkce',
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      });

      forms.signup.addEventListener('submit', (event) => {
        event.preventDefault();
        const email = document.querySelector('#signupEmail').value.trim();
        const password = document.querySelector('#signupPassword').value;
        const displayName = document.querySelector('#signupName').value.trim();
        if (password.length < 8) {
          setMessage('Please choose a password with at least 8 characters.', 'error');
          return;
        }
        submit(forms.signup, () => client.auth.signUp({
          email,
          password,
          options: {
            data: { display_name: displayName },
            emailRedirectTo: redirectUrl(),
          },
        }), 'Your account is ready. Check your email and follow the verification link before signing in.', 'Creating your account…');
      });

      forms.login.addEventListener('submit', (event) => {
        event.preventDefault();
        const email = document.querySelector('#loginEmail').value.trim();
        const password = document.querySelector('#loginPassword').value;
        submit(forms.login, () => client.auth.signInWithPassword({ email, password }), 'You are signed in.', 'Signing you in…');
      });

      forms.forgot.addEventListener('submit', (event) => {
        event.preventDefault();
        const email = document.querySelector('#forgotEmail').value.trim();
        submit(forms.forgot, () => client.auth.resetPasswordForEmail(email, {
          redirectTo: redirectUrl(),
        }), 'If an account uses that email, a password-reset link is on its way.', 'Sending your reset email…');
      });

      forms.reset.addEventListener('submit', (event) => {
        event.preventDefault();
        const password = document.querySelector('#resetPassword').value;
        const confirmation = document.querySelector('#resetPasswordConfirm').value;
        if (password.length < 8) {
          setMessage('Please choose a password with at least 8 characters.', 'error');
          return;
        }
        if (password !== confirmation) {
          setMessage('Those passwords do not match yet.', 'error');
          return;
        }
        submit(forms.reset, async () => {
          const result = await client.auth.updateUser({ password });
          if (result.error) return result;
          const signOutResult = await client.auth.signOut({ scope: 'local' });
          return signOutResult;
        }, 'Your password has been updated. Please sign in with your new password.', 'Updating your password…');
      });

      logoutButton.addEventListener('click', async () => {
        logoutButton.disabled = true;
        logoutPending = true;
        try {
          const { error } = await client.auth.signOut({ scope: 'local' });
          if (error) {
            logoutPending = false;
            const text = authErrorMessage(error);
            setMessage(text, 'error');
            onError(text);
          }
        } catch (error) {
          logoutPending = false;
          const text = authErrorMessage(error);
          setMessage(text, 'error');
          onError(text);
        } finally {
          logoutButton.disabled = false;
        }
      });

      const { data } = client.auth.onAuthStateChange((event, session) => {
        const sequence = ++eventSequence;
        Promise.resolve().then(() => handleSession(event, session, sequence));
      });
      subscription = data.subscription;
      return true;
    }

    return {
      initialize,
      getClient: () => client,
      getUser: () => user,
      destroy: () => subscription?.unsubscribe(),
      showMode,
      setMessage,
      authErrorMessage,
    };
  }

  return { createAuthController, authErrorMessage, isConfigured };
}));
