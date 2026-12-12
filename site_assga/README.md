# Portal ASSGA

## Development

From the repository root, run `npm run dev`. The app uses
`site_assga/data/assga-data.json` for local persistence when Supabase is not
configured.

## Supabase persistence

Production deployments require a Supabase project. In the Supabase SQL Editor,
apply `supabase/migrations/20261203000000_create_assga_app_state.sql`. Then set
these server-side environment variables in the deployment:

- `SUPABASE_URL`: the Supabase project URL.
- `SUPABASE_SERVICE_ROLE_KEY`: the project service-role key. Keep it secret;
  never expose it to browser code.

The app stores its association records in the `assga_app_state` JSONB row. The
database function uses a revision check to reject stale writes instead of
silently overwriting newer data. If two deployed instances save concurrently,
the conflicting request fails and should be retried after refreshing the app.
Uploaded member photos are stored in the public `assga-uploads` Supabase
Storage bucket; other static site images remain part of the deployment. The
deployment fails to initialize if Supabase is missing or unavailable; it does
not fall back to ephemeral serverless storage.

## Vercel deployment

The repository root contains a Vercel configuration that routes requests to
`site_assga/server.ts` and installs the app dependencies. Set the Supabase
environment variables above before deploying. If the Vercel project is instead
configured with `site_assga` as its Root Directory, its local `vercel.json`
supports that layout as well.

## Cloudflare Workers deployment

This is a server-rendered Express application, so deploy it as a Worker rather
than as a static Cloudflare Pages site. Configure the Cloudflare Worker project
with `site_assga` as its Root Directory and use `npm run cf:deploy` to deploy;
`npm run cf:dev` starts a local Worker preview. The Wrangler configuration
precompiles EJS templates for the Worker runtime and serves the `public/`
directory through Workers Static Assets.

Set `SUPABASE_URL` as a Worker variable and add `SUPABASE_SERVICE_ROLE_KEY`,
`SESSION_SECRET`, and (if used) `GEMINI_API_KEY` as Worker secrets. Apply the
Supabase migration described above before deploying. Member photo uploads use
memory storage in the Worker and are saved to the configured Supabase Storage
bucket.