# Phase 3.2: Sign-in and account setup

My Life Studio now has screens for creating an account, verifying an email address, signing in, signing out, and resetting a forgotten password. A signed-in person can save their display name, avatar, and planner theme to their own profile.

The planner stays hidden until sign-in succeeds. Existing browser planner data is kept: the first account used on a device can continue with the existing `ritm-data`, and other accounts on that device use separate browser storage. Nothing removes or uploads the old planner data in this phase. Planner lists and notes remain stored in the browser; this change does not turn on cloud planner synchronization.

## What is needed before sign-in can work

No Supabase project has been connected and no project credentials are included here. A project administrator should do these steps only after the project and its settings have been created and reviewed:

1. Create or select the approved Supabase project.
2. Apply the Phase 3.1 database migration so the `profiles` table, profile-creation trigger, and row-level security rules are present.
3. In the Supabase dashboard, make sure email sign-up and email confirmation are enabled. Add the final hosted My Life Studio address to the allowed redirect URLs. The sign-up and password-reset links return to the page's current address.
4. In the project's API settings, copy the **Project URL** and the **publishable key**. Do not copy a secret key, service-role key, database password, or personal access token.
5. Replace the two placeholder values in `supabase-config.js`:

   ```js
   window.MLS_SUPABASE_URL = 'YOUR_SUPABASE_URL';
   window.MLS_SUPABASE_PUBLISHABLE_KEY = 'YOUR_SUPABASE_PUBLISHABLE_KEY';
   ```

   These correspond to the public frontend settings `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. This is a static website, so its public settings are visible in the browser; the publishable key is designed for this use and database row-level security protects account data. Never put a secret key in this file.

6. If publishing from GitHub Pages' `/docs` folder, make the same two edits to `docs/supabase-config.js`. Keep `index.html`, `lib/auth.js`, `supabase-config.js`, and `sw.js` in the root and `docs` copies in sync.
7. Review the project URL, redirect settings, database migration, and key type before publishing the settings. This pull request does not publish or deploy them.

Until a real URL and publishable key are supplied after that review, the app shows a setup message and does not connect to Supabase or reveal saved planner information.

## Account and data protections

- The browser client uses Supabase Auth's PKCE flow and its normal persistent, refreshable session handling.
- The database creates a blank profile when Auth creates a user. The app reads and updates only that signed-in user's `profiles` row; the Phase 3.1 row-level security policies enforce ownership.
- The browser uses only the Supabase publishable key. There is no service-role key or privileged credential in the app.
- The original `ritm-data` is not deleted or overwritten for a different account. A small local ownership marker keeps the legacy planner with its first signed-in account on that browser; other accounts get their own storage key.
- Planner records are not sent to Supabase by this phase. Use the existing Backup feature before changing devices or browsers.

## Local checks

Run the app tests with Node.js:

```sh
node --test tests/*.test.js
```

They exercise the authentication screens' requests and messages without signing in to a real project.
