import { createClient } from 'npm:@supabase/supabase-js@2';
import { createAiCompanionHandler } from '../../../lib/ai-companion.mjs';

const handler = createAiCompanionHandler({
  env: { get: (name: string) => Deno.env.get(name) },
  createUserClient: (url: string, publishableKey: string, accessToken: string) => createClient(
    url,
    publishableKey,
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
        detectSessionInUrl: false,
      },
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
    },
  ),
});

Deno.serve(handler);
