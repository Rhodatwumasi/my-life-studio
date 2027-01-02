# Phase 3.1: Database foundation

This phase adds the database design and migration safeguards without connecting a Supabase project or changing the existing planner UI.

## In plain language

- **Profiles** hold a person's display name, avatar, theme, and preferences.
- **Planner records** hold one row for each task, appointment, goal, journal entry, transaction, and other existing planner item. The original item is kept as JSON so fields the current app already uses are not dropped.
- **Legacy migrations** hold a private copy of the user's original `ritm-data` until the user confirms the cloud copy is correct.
- **Vision-board images** go in a private storage bucket. The database stores a private file path rather than making an image link public.

Every user-owned row is tied to the signed-in Supabase account. Row Level Security (RLS) is the database's rule that checks the account on every read and change. A browser request cannot select another user's rows just by changing an ID.

## Authentication architecture

Use Supabase Auth for email/password sign-up, email confirmation, sign-in, sign-out, and password recovery. A later web client should use Supabase's supported client SDK and PKCE browser flow. The public/publishable project key may be in the browser; it is not a database password and does not grant access without a valid user session and the database policies. Never put a service-role key, database password, or other privileged key in HTML, JavaScript, GitHub Pages settings exposed to the browser, or a checked-in file.

The trigger in the migration creates an empty profile when Supabase Auth creates an account. It does not copy user-supplied profile metadata into database fields. Future Android and iOS clients can use the same authentication and row ownership model.

No Supabase SDK dependency or live project credentials are added in this phase.

## Existing-data migration

The existing app stores one JSON object under the browser localStorage key `ritm-data`. It contains profile values, settings, and these lists: `tasks`, `events`, `goals`, `prayers`, `bible`, `journal`, `posts`, `transactions`, `meals`, `habits`, `shopping`, `wishlist`, `books`, and `notes`.

`lib/legacy-migration.mjs` prepares a migration request without editing `ritm-data`. It stores a retry ID under a separate, account-specific localStorage key, so a failed network attempt can be retried with the same ID. The cloud handler is injected; this phase does not make network calls.

The database import function:

1. Requires a signed-in account and valid JSON object/collection shapes.
2. Refuses to run if the account already has planner records, non-empty preferences, or an existing migration. Existing cloud profile fields are retained; legacy values fill only fields that are still unset.
3. Writes the profile, each list item, and the original source snapshot in one database transaction.
4. Is safe to retry with the same migration ID and same source. Reusing the ID with different data is rejected.
5. Keeps the original browser data unchanged. The local migration helper also refuses to report success unless the cloud handler returns the same migration ID and item count.
6. Keeps the cloud snapshot private until the imported records complete a successful sync. The app then confirms the migration automatically, removing only the extra cloud snapshot; the original localStorage data is retained.

The current vision-board image is a compressed data URL inside `settings.vision`. During migration, upload that image to the private `vision-boards` bucket under a path beginning with the signed-in user's ID, then pass that path to the import function. The transaction verifies the file exists in the private bucket before replacing the data URL in cloud profile preferences with a file path. If initial sync fails or has conflicts, the exact original JSON remains in the private migration snapshot until a later successful sync.

The importer intentionally does not merge into a non-empty cloud planner. If a person has different local planners on several devices, those copies must be reviewed and reconciled before a later explicit merge workflow; silently picking one could lose data.

## Database and access controls

- `profiles.id` and `planner_records.user_id` reference Supabase Auth users and cascade when an account is deleted.
- RLS is enabled and forced for every public user-owned table. Profile and planner policies compare the row owner to `auth.uid()`.
- Migration snapshots are readable only by their owner. Direct client inserts and updates are not granted; the import and confirmation functions verify the signed-in owner.
- The image bucket is explicitly private. Storage policies require the first path segment to equal the signed-in user's ID for reads, uploads, edits, and deletes.
- Privileged migration functions use a fixed SQL search path, check `auth.uid()`, and are executable only by authenticated users.
- Planner deletions use owner-scoped tombstone rows with cleared payloads so offline deletes propagate without retaining the deleted content. The AI context query excludes tombstoned rows.
- No service-role key or database credential belongs in the browser.

At this stage, planner list items are stored as separate records with a collection name and their original JSON payload. This retains current feature data while providing record-level ownership and synchronization. A future feature that needs typed server-side querying (for example, calendar reminders) can add typed columns or tables in a later migration.

## Local database tests

The pgTAP isolation suite is in `supabase/tests/database_foundation.test.sql`. With Docker available, run:

```sh
supabase start
supabase test db
supabase stop
```

The Node migration tests have no added dependencies:

```sh
node --test tests/*.test.js
```

The local Supabase config uses localhost URLs only. Before enabling production sign-in, set the actual GitHub Pages URL and approved OAuth redirect URLs in the Supabase project dashboard; do not put project secrets in this repository.

## Not included in this phase

This phase does not connect an account, deploy the migration, add login screens, upload an image, or synchronize the running planner. Those require a later application-integration stage and a reviewed Supabase project configuration.
