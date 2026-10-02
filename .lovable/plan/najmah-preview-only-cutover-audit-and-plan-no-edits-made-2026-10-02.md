# Najmah preview-only cutover: audit and plan (no edits made)

## Findings

1. **Which database the preview uses now:** Lovable Cloud project `obafpnloxexvyiodpsxz`. It's set in three places, and all three agree:
   - the project-root `.env` (auto-written by the Lovable Cloud binding)
   - `src/lib/env.ts`, a built-in fallback (URL plus publishable key) used if the env vars are empty
   - the auto-generated `src/integrations/supabase/client.ts`, which reads `env.ts`

2. **Env vars:** `VITE_SUPABASE_URL` is set to `https://obafpnloxexvyiodpsxz.supabase.co`. `VITE_SUPABASE_PUBLISHABLE_KEY` is present (value not shown). `VITE_SUPABASE_PROJECT_ID` is `obafpnloxexvyiodpsxz`. The same values are used for preview and build.

3. **VITE_API_URL:** not set. `src/api/client.ts` falls back to `https://najmah-api.nextnext-gen.com/api/v2`.

4. **How to connect the external Golden project:** there's no supported way to swap this project to `srdocrwvovbxvzsrsdml`. Lovable Cloud can't be disconnected once enabled, and the "connect Supabase" integration doesn't apply to a Cloud project. `.env` and `client.ts` are auto-managed and can't be edited. The only lever is app code: make `src/lib/env.ts` choose Golden for preview. The Golden URL and anon key are publishable, so they can live in code.

5. **Does preview affect the live site?** Code and env changes show up in preview right away. The live site only changes when someone clicks Publish/Update. Backend changes (migrations, functions, secrets) on the Cloud project go live immediately, but this plan makes none.

6. **Smallest safe change (preview-only):**
   - In `src/lib/env.ts`, pick Golden only when the page is opened on the preview address (`id-preview--*.lovable.app`) or localhost. Otherwise keep `obafpnloxexvyiodpsxz`.
   - Optionally do the same in `src/api/client.ts` for the Backend Core address, once an HTTPS test address exists (see 7).
   - Don't publish. Note that if someone publishes later, the live site still keeps the old project, because of the address check.
   - Things to know:
     - A Golden sign-in is a separate account. The preview login cookie/localStorage key changes to `sb-srdocrwvovbxvzsrsdml-auth-token`.
     - Google sign-in in preview goes through Lovable's sign-in service tied to Cloud, so it probably won't produce a Golden session. Plan on email and password only.
     - Edge Functions called through `supabase.functions.invoke` would then hit Golden's functions, which must already be deployed there.

7. **Backend Core on localhost:3205:** the preview can't reach it. The preview runs in the user's browser, where `localhost` means their own machine. It needs an HTTPS address on the VPS, for example `https://najmah-api-staging.nextnext-gen.com/api/v2` (reverse proxy to 3205, valid TLS), with:
   - CORS allowing `https://id-preview--fa3d6a6d-5d64-44dc-8cd1-f2eaceae3a9a.lovable.app`, credentials, and the Authorization, Content-Type and Idempotency-Key headers
   - Backend Core checking sign-in tokens against the Golden project

   The current API address stays unchanged.

8. **Customer paths that still go straight to the database or Edge Functions (bypassing Backend Core):**
   - **Sign-in and session:** Supabase sign-in by design, and the token is forwarded to Backend Core.
   - **Children:** delete is a direct `child_profiles` delete (`src/api/children.api.ts:141`). Other operations go through Backend Core.
   - **Stories:** list delete is a direct `stories` delete (`src/hooks/useStories.ts:118`). Create and status checks go through Backend Core (`/stories`, polling).
   - **Illustrations, single-page redraw, PDF, saved-story narration, checkout, subscription and features:** all through Backend Core.
   - **Downloads:** EPUB, batch ZIP and refresh-bundle use Edge Functions (`storyDownloads.ts:138/158/179`). `download_history` and `download_audit_log` are written directly, plus one direct database function call (`:455`).
   - **Narration without a saved story, guest trial, AI story helper:** Edge Functions (`narrate-story-edge`, `trial-*`, `aiStoryApi.ts:138`).
   - **Parent:** direct `bedtime_schedules` delete.
   - **Admin:** payment approve/reject use database functions; `aiAdminApi`, `adminApi`, `blogAdminApi`, `Admin.tsx` and the orders, contact and audio admin pages read and write tables directly.

## Proposed steps (after approval)
1. Add the preview-only Golden switch in `src/lib/env.ts`, with the Golden URL and publishable key supplied by you.
2. Once you give me the HTTPS staging API address, add the same preview-only switch to `src/api/client.ts`.
3. Confirm in a browser that the preview talks to Golden and the live site still uses the current project.
4. Don't publish.

## Needed from you
- The Golden publishable (anon) key. It's safe to share; never share the service key.
- The HTTPS staging address for Backend Core.
- Confirmation that the Golden project has the schema, rules and Edge Functions the remaining direct paths use.
