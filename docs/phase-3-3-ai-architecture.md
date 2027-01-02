# Authentication hardening and AI Companion architecture

This change strengthens session transitions and profile setup, adds explicit per-category AI privacy preferences, and provides a server-side integration boundary for a future Personal AI Companion. It does not activate AI, connect a Supabase project, deploy an Edge Function, or turn on planner synchronization.

## What is active now

- Supabase Auth remains responsible for email/password sign-up, confirmation links, login, reset links, and persistent PKCE sessions.
- Expired sessions return to sign-in. While a session or account switch is being checked, the planner remains hidden. Signing out clears the visible planner, profile name/avatar, navigation, and in-memory records.
- Existing account profile rows are only filled where profile fields are blank. The first signed-in account on an existing browser keeps the original `ritm-data`; another account gets a separate key. The legacy key is never deleted.
- Planner, finance, wellness, faith, and journal features remain in their current sections.
- Users can save individual future-AI access preferences in their own `profiles.preferences.aiCompanionConsent` JSON object. Every category starts off. Saving a preference does not send anything to an AI provider.

## Future AI request boundary

`supabase/functions/ai-companion/index.ts` is an Edge Function entry point with JWT verification enabled in `supabase/config.toml`. The shared handler in `lib/ai-companion.mjs`:

1. Accepts only the configured site origin and POST requests.
2. Requires a valid user access token, then creates a Supabase client with the **publishable key and that user's token**. It does not use a service-role key.
3. Requires the user to confirm provider processing for each message and requests explicit data-scope names.
4. Reads saved, per-user preferences from `profiles` and rejects a request if any requested scope is not allowed.
5. If allowed, fetches only the corresponding collections from `planner_records`, filtered by the authenticated user's ID and protected by the existing RLS policies.
6. Caps message and context sizes and sends only the selected records and message to a server-configured, OpenAI-compatible chat-completions endpoint. Provider credentials are read from server-side environment secrets, never browser files. Redirects are rejected and provider failures return generic messages without logging prompts or provider diagnostics.

The scope-to-collection mapping is: `schedule` (tasks, events, goals), `finance` (transactions), `wellness` (meals, habits), `faith` (prayers, bible), and `journal` (journal). Sensitive categories are separately opt-in. The function is not wired to a chat UI and cannot run until an administrator configures and deploys a real provider and Supabase project. A later cloud-sync milestone must populate `planner_records` before it can provide planner context. Do not send legacy local data to this function as part of this phase.

This adapter expects an OpenAI-compatible chat-completions API. If a selected provider uses a different API, implement and review a server-side provider adapter; do not make a browser request with a provider secret.

## Connecting a real Supabase project

Only do this after a project administrator has created and reviewed the project, redirect domain, database migration, and chosen AI provider:

1. Apply `supabase/migrations/20270101230000_database_foundation.sql` to the project. Its profile and planner RLS policies are required.
2. In Supabase Auth settings, enable email signup and email confirmations. Add the final deployed app URL to allowed redirect URLs.
3. Copy the project URL and **publishable key** into `supabase-config.js`. If GitHub Pages publishes from `docs`, make the same change in `docs/supabase-config.js`. Never put a secret/service-role key in either file.
4. If the administrator has approved cloud setup, install the Supabase CLI and link it to the reviewed project. Then apply the checked-in database migration and deploy the Edge Function:

   ```sh
   supabase link --project-ref YOUR_PROJECT_REF
   supabase db push
   supabase functions deploy ai-companion
   ```

   `YOUR_PROJECT_REF` is the project reference shown in the reviewed Supabase dashboard. Do not run these commands against an unreviewed or unintended project.
5. In Supabase's Edge Function secrets settings, add the following values. Put the provider API key in the server-side secrets form only; do not put it in `supabase-config.js`, HTML, or a checked-in file. Do not paste it into a terminal command that may be saved in shell history.
   - `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` for authenticated, RLS-scoped reads.
   - `AI_ALLOWED_ORIGIN` set to the exact HTTPS origin hosting the app (origin only, no path or trailing slash).
   - `AI_PROVIDER_CHAT_COMPLETIONS_URL` set to the provider's HTTPS chat-completions endpoint.
   - `AI_PROVIDER_API_KEY` set as a **server-side Supabase Function secret**, never in source control or the website.
   - `AI_PROVIDER_MODEL` set to an approved model name.
6. Review the function's provider, retention, privacy, and cost policies before deployment. Supabase/Auth, email, and provider access are not configured by this pull request.

Until that review and configuration are complete, the app displays no AI chat and makes no AI-provider requests.

## Local checks and external prerequisites

Run:

```sh
node --test tests/*.test.js
```

The local tests cover the auth state transitions, account switching, profile permissions, privacy gating, authenticated per-user query scoping, provider configuration, bounded payloads, and existing planner sections. They use mocked clients and a fake provider. Real email delivery, email confirmation, token expiry against Supabase, deployed RLS behavior, browser-to-project redirects, and any real AI-provider request require an explicitly configured project/provider and cannot be verified locally without connecting to one.
