# Cortex (askcortex.cyou)

Source export of the live site, taken 2026-12-08 from production deployment dpl_7frZExbTwhSu4Jv8XXHaUjZUFPru.
Next.js (App Router) + TypeScript. The landing page at / is the static file public/landing.html (served through a rewrite in next.config.ts). The chat app is at /app.

## Run it locally
Needs Node 20 or newer (production runs Node 26).

```
npm install
npm install next-auth@5.0.0-beta.32   # not listed in package.json; production installs this exact version right after npm install
cp .env.example .env.local            # then fill in your own values
npm run dev                           # http://localhost:3000 = landing page, /app = chat
```

Production uses the same two install commands and then `npm run build`. There is no lockfile, so versions resolve at install time, exactly as they do on Vercel.

## Layout
- `public/landing.html` - static landing page (loads Tailwind and Google Fonts from a CDN, so it needs internet access)
- `src/app/app/page.tsx` - entry of the chat app (/app)
- `src/app/api/*` - route handlers: chat, chat/jobs (background jobs), images, models, tools, tts, locale, auth
- `src/components/*` - UI; `Workspace.tsx` is the main chat screen
- `src/lib/*` - model upstream, background job runner and store, image tools, i18n (9 locales), helpers
- `src/hooks/useWebContainer.ts` and `src/lib/webcontainer.ts` - in-browser code sandbox (WebContainer)
- `supabase/schema.sql` - tables and sweeper for the background jobs
- `vercel.json` - Vercel project config (keys: name)

## UI/UX and design tooling

- The landing page and chat UI share the Cortex hexagonal mark, IBM Plex Sans and JetBrains Mono, and the existing carbon/graphite monochrome palette.
- Impeccable is installed project-locally at `.agents/skills/impeccable/` for Codex-compatible coding agents. To reinstall: `npx impeccable install -y --providers=codex --scope=project --no-hooks`.
- Run a source scan with `npx impeccable detect public/landing.html src/components src/app/globals.css`.

## Environment variables (names only, no values are included)
- `AGNES_API_KEY` - set on the live site; used in src/app/api/images/route.ts, src/lib/image-proxy-token.ts
- `AGNES_API_KEYS` - not set on the live site; used in src/app/api/images/route.ts
- `AGNES_API_KEY_<n>` - numbered extra keys; used in src/app/api/images/route.ts
- `AGNES_API_KEY_1` - not set on the live site; used in src/lib/image-proxy-token.ts
- `AGNES_API_KEY_2` - set on the live site; used in src/lib/image-proxy-token.ts
- `AGNES_BASE_URL` - set on the live site; used in src/app/api/images/route.ts
- `AUTH_GOOGLE_ID` - set on the live site; used in auth.ts, src/app/api/auth/[...nextauth]/route.ts
- `AUTH_GOOGLE_SECRET` - set on the live site; used in auth.ts, src/app/api/auth/[...nextauth]/route.ts
- `AUTH_SECRET` - set on the live site; used in src/app/api/auth/[...nextauth]/route.ts, src/lib/image-proxy-token.ts
- `BRAVE_API_KEY` - not set on the live site; used in src/lib/web-tools.ts
- `NEXTAUTH_SECRET` - not set on the live site; used in src/app/api/auth/[...nextauth]/route.ts
- `NVIDIA_API_KEY` - set on the live site; used in src/app/api/models/route.ts, src/lib/llm-upstream.ts
- `NVIDIA_BASE_URL` - set on the live site; used in src/app/api/models/route.ts, src/lib/llm-upstream.ts
- `OPENROUTER_API_KEY` - not set on the live site; used in src/app/api/models/route.ts, src/app/api/tts/route.ts, src/lib/llm-upstream.ts
- `OPENROUTER_API_KEY_1` - set on the live site; used in src/app/api/models/route.ts, src/app/api/tts/route.ts, src/lib/llm-upstream.ts
- `OPENROUTER_API_KEY_2` - set on the live site; used in src/app/api/models/route.ts, src/app/api/tts/route.ts, src/lib/llm-upstream.ts
- `OPENROUTER_API_KEY_3` - set on the live site; used in src/app/api/models/route.ts, src/app/api/tts/route.ts, src/lib/llm-upstream.ts
- `OPENROUTER_BASE_URL` - set on the live site; used in src/app/api/tts/route.ts, src/lib/llm-upstream.ts
- `ORCAROUTER_API_KEY` - set on the live site; used in src/app/api/models/route.ts, src/lib/llm-upstream.ts
- `ORCAROUTER_API_KEY_1` - not set on the live site; used in src/app/api/models/route.ts, src/lib/llm-upstream.ts
- `ORCAROUTER_API_KEY_2` - not set on the live site; used in src/app/api/models/route.ts, src/lib/llm-upstream.ts
- `ORCAROUTER_API_KEY_3` - not set on the live site; used in src/app/api/models/route.ts, src/lib/llm-upstream.ts
- `ORCAROUTER_BASE_URL` - set on the live site; used in src/lib/llm-upstream.ts
- `SEARXNG_URL` - not set on the live site; used in src/lib/web-tools.ts
- `SERPER_API_KEY` - not set on the live site; used in src/lib/web-tools.ts
- `SUPABASE_SERVICE_ROLE_KEY` - set on the live site; used in src/lib/chat-jobs-store.ts
- `SUPABASE_URL` - set on the live site; used in src/lib/chat-jobs-store.ts
- `TAVILY_API_KEY` - not set on the live site; used in src/app/api/tools/fetch/route.ts, src/lib/web-tools.ts

## Pages and API routes
- /api/auth/[...nextauth]  (api)
- /api/chat/jobs/[id]  (api)
- /api/chat/jobs  (api)
- /api/chat/jobs/sweep  (api)
- /api/chat  (api)
- /api/images/proxy  (api)
- /api/images  (api)
- /api/locale  (api)
- /api/models  (api)
- /api/tools/fetch  (api)
- /api/tools/search  (api)
- /api/tts  (api)
- /app  (page)

## Backend (Supabase)
Background chat jobs keep their state in two Supabase tables, defined in supabase/schema.sql together with the pg_cron sweeper that revives stalled jobs. The server talks to Supabase with the service role key, and Row Level Security blocks every other role. After creating the tables, insert a random string as `sweep_key` into `public.cortex_internal`; the sweeper sends it to /api/chat/jobs/sweep as the x-sweep-key header.

## Notes
- Image generation goes through the AGNES_* keys. Video generation was removed on 2026-12-08 (code and database columns).
- On Vercel this tree is assembled at build time by small patch scripts applied to a base upload. That step has already been applied here, so the scripts are not included and must not be re-applied.
