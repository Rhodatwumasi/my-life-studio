# Milestone 4: Supabase sync and AI Companion

## Implemented

- Added an AI Companion navigation section with local conversation history, new/clear controls, suggested prompts, responsive chat layout, typing feedback, per-category consent checkboxes, and per-message provider-processing confirmation.
- Added a cloud-sync library that preserves local data, queues offline changes, propagates deletions with payload-cleared tombstones, preserves migration keys, and records conflicting edits for explicit local/cloud review.
- The private migration snapshot is confirmed and cleared only after all imported records sync successfully; local browser data remains unchanged.
- Added private vision-board uploads to the existing `vision-boards` bucket.
- Added account-scoped AI conversation storage in Supabase with RLS.
- Updated settings and PWA caching for the companion and cloud-sync module.
- Existing authentication, RLS foundation, and server-side AI provider boundary remain in place.

## Required participation

No live Supabase project or provider credentials were available, so real project behavior is not claimed here.

1. Create or select the reviewed Supabase project.
2. Apply migrations:
   ```sh
   supabase link --project-ref YOUR_PROJECT_REF
   supabase db push
   ```
3. Set `MLS_SUPABASE_URL` and `MLS_SUPABASE_PUBLISHABLE_KEY` in `supabase-config.js` and `docs/supabase-config.js`.
4. Configure Auth redirect URLs for the exact deployed HTTPS origin.
5. Deploy the AI function:
   ```sh
   supabase functions deploy ai-companion
   ```
6. Set Edge Function secrets:
   - `SUPABASE_URL`
   - `SUPABASE_PUBLISHABLE_KEY`
   - `AI_ALLOWED_ORIGIN`
   - `AI_PROVIDER_CHAT_COMPLETIONS_URL`
   - `AI_PROVIDER_API_KEY`
   - `AI_PROVIDER_MODEL`
7. Review and test RLS, storage policies, migration, account isolation, conflict behavior, and provider errors against the configured project.

## Provider

The existing `ai-companion` function expects an OpenAI-compatible chat-completions endpoint. Provider credentials must remain in Supabase Function secrets. Until configured, the UI reports the provider/configuration error and does not claim that a provider reply was generated.
