# Mefor Systems website

Corporate website for Mefor Systems LLC, built on Next.js 15 App Router. The site retains the existing Supabase-powered snippets, authentication, and attachment features under `/snippets`.

## Local development

Use Node.js 26 (see `.nvmrc`). Install dependencies with `npm ci`, then run `npm run dev`. Run `npm run lint`, `npm run typecheck`, and `npm run build` before publishing.

## Production setup

The project currently uses Next.js static export and a GitHub Pages workflow. The build output is `out/`. No Next.js server or API routes are required. Canonical URLs, sitemap, and robots metadata point to `https://meforsystems.com`. The `public/CNAME` file is copied into the export.

For this GitHub Actions publishing workflow, GitHub Pages does not use the `CNAME` file to assign the domain. Before publication, set `meforsystems.com` as the custom domain in the repository's **Settings → Pages**. In Cloudflare, add the GitHub Pages apex web records and, if desired, a `www` CNAME pointing directly to `metiago.github.io`. The supplied `meforsystems.com.txt` DNS export has MX, SPF, and DKIM records but no web-hosting A or CNAME records; preserve the mail records when adding web records. The owner will configure GitHub Pages, Cloudflare, and DNS separately.

Set these **public** build variables in the deployment environment:

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`

Use the Supabase publishable/anon key only. Never place a service-role key in a `NEXT_PUBLIC_` variable. The existing snippets features rely on the current Supabase tables, storage bucket, and policies; no changes to them are included in the corporate rebrand.

Do not set `NODE_TLS_REJECT_UNAUTHORIZED=0` in the deployment environment. A local build reported that this override is currently present in the shell environment; it is not defined in the project `.env` file.

## Contact form

The contact page submits to a Supabase RPC. For a new Supabase project, review and apply `supabase/migrations/20261204000000_contact_inquiries.sql`. This migration creates a separate `contact_inquiries` table and a validated submission function. It does not modify existing tables. Public callers can submit through the function but cannot read stored inquiries. The currently linked production project received this migration on December 4, 2026.

The form performs client validation; the database function repeats validation, ignores the honeypot field, and limits repeated submissions from the same email address. The owner must arrange a process to review inquiries in Supabase. No outbound email integration is configured. Verify a test submission in the intended project before launch.

Before public release, verify the deployment variables, domain, and a real test inquiry. Pushing to `master` triggers the existing GitHub Pages deployment workflow. The linked project does not have a Supabase CLI migration-history table, so reconcile its existing migrations before using `supabase db push` against it; the contact migration was applied through Supabase's Management API.
