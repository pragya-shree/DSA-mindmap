# Owner-Only Supabase Setup Guide

This tracker is locked down to **one single owner account** using three independent server-side security layers:

1. **Public signups disabled** in Supabase Auth.
2. **Before User Created Auth Hook** (`public.restrict_signup_to_owner`) that rejects any email except your authorized owner email, even if someone calls the Auth API directly.
3. **Strict Postgres Row Level Security (RLS)** on every table (`app_owner`, `questions`, `custom_patterns`) requiring an authenticated JWT matching both your `auth.users.id` **and** your authorized email in `public.app_owner`.

No secret keys (`service_role`, database password, etc.) and no personal email address are ever stored in the frontend code.

---

## Step 1: Create a Supabase project

1. Create a free project at <https://supabase.com/dashboard>.
2. Note your **Project URL** and **public `anon` / `publishable` key** from **Project Settings → API**.
   - **Never** copy your `service_role` / secret key into any frontend file.

## Step 2: Create your owner account & disable public signups

1. Go to **Authentication → Sign In / Providers → Email**:
   - Turn **OFF** **Allow new users to sign up** (blocks public registration).
   - Keep **Email** enabled.
   - Click **Save**.
2. Go to **Authentication → Users → Add user → Create new user**:
   - Enter **your authorized email** and a strong password (12+ characters).
   - Check **Auto Confirm User** and create the user.

## Step 3: Run the database schema & RLS script

1. Open **SQL Editor → New query**.
2. Copy the entire contents of [supabase/schema.sql](./supabase/schema.sql) and paste it in.
3. Uncomment **Section 6** at the bottom and replace `YOUR_OWNER_EMAIL_HERE` with the exact email you used in Step 2.
4. Click **Run**.

This creates:
- `public.app_owner` (single-row table enforcing one owner, zero client write policies)
- `public.is_owner()` (server-side check validating `auth.role()`, `auth.uid()`, and `auth.jwt() ->> 'email'`)
- `public.restrict_signup_to_owner(event jsonb)` (Auth Hook function)
- `public.questions` and `public.custom_patterns` with `ENABLE` + `FORCE ROW LEVEL SECURITY`
- Explicit `SELECT`, `INSERT`, `UPDATE`, `DELETE` policies restricted `TO authenticated` and `is_owner()`
- `REVOKE ALL ... FROM public, anon;` on all tables and functions

## Step 4: Enable the Before User Created Auth Hook

1. Go to **Authentication → Hooks**.
2. Click **Add hook → Before User Created**.
3. Choose **Postgres Function**:
   - Schema: `public`
   - Function: `restrict_signup_to_owner`
4. Save.

Now, even if public signups were ever accidentally turned back on, no unauthorized email can register.

## Step 5: Configure Site URL & Redirect URLs

Go to **Authentication → URL Configuration**:
- **Site URL**: your deployed app URL (e.g., `https://pragya-shree.github.io/DSA-mindmap/`)
- **Redirect URLs**: add your deployed URL and, for local testing, `http://localhost:8080/` (or whichever port you use).

## Step 6: Configure the frontend (`config.js`)

Edit [config.js](./config.js) with **only** your public Project URL and public anon/publishable key:

```js
window.DSA_CONFIG = {
  SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co',
  SUPABASE_ANON_KEY: 'YOUR-PUBLIC-ANON-OR-PUBLISHABLE-KEY'
};
```

> Do **not** put `service_role`, your DB password, or your owner email in `config.js`.

## Step 7: Run locally or deploy

Because auth sessions and password reset redirects require HTTP/HTTPS, avoid opening `index.html` directly via `file://`.

**Local preview:**
```bash
npx serve .
```
(or `python -m http.server 8080`), then open `http://localhost:8080`.

**Cross-device hosting:**
Push the repository to GitHub Pages, Netlify, Vercel, or Cloudflare Pages (zero build step required). Sign in with your owner email and password on any phone, tablet, or laptop to access and sync your data.

## Step 8: Verify RLS & access security

Run the commented-out checks in **Section 7** of [supabase/schema.sql](./supabase/schema.sql) inside the SQL Editor:
- `anon` role receives `permission denied` on `questions`, `custom_patterns`, and `app_owner`.
- A non-owner authenticated JWT receives `0` rows from `questions` and `false` from `public.is_owner()`.
- Unauthenticated `curl` check (should return `401` or `403`, never your records):
  ```bash
  curl -i "https://YOUR-PROJECT-REF.supabase.co/rest/v1/questions?select=*" \
    -H "apikey: YOUR-PUBLIC-ANON-KEY"
  ```

## Migrating existing browser data

If you already saved questions in your browser's old IndexedDB storage (`dsa-map`), **sign in first**, then open **Menu → Backup** and click **Migrate old browser data** (or use the banner that appears on the List view). Existing data is never read or shown before login.

## Enabling Voice Explanations (existing projects)

For an already-configured Supabase project, open **SQL Editor → New query**, paste the contents of [supabase/voice_notes.sql](./supabase/voice_notes.sql), and click **Run**.

This creates:
- The strictly private `voice-notes` Storage bucket (`public = false`, 25 MB limit, audio MIME types only)
- The `public.question_recordings` metadata table with `ENABLE` + `FORCE ROW LEVEL SECURITY`
- Owner-only `SELECT`, `INSERT`, `UPDATE`, and `DELETE` policies on both `public.question_recordings` and `storage.objects` scoped to `<owner_id>/<question_id>/<recording_id>.<ext>`

Unauthenticated visitors cannot list, upload, stream, or delete audio files. All playback downloads audio using the authenticated owner session (`blob:` URLs revoked on modal close / sign-out) rather than public URLs.

## Enabling Public Read-Only Graph Mode

To let unauthenticated visitors explore the complete graph (all categories, patterns, custom patterns, and question titles **only**) with zero access to private data:

1. Open **Supabase Dashboard → SQL Editor → New query**.
2. Paste and run [supabase/public_graph.sql](./supabase/public_graph.sql).

This creates separate read-only projection tables synced automatically by server-side triggers:
- `public.public_graph_patterns` (`topic`, `name` only)
- `public.public_graph_nodes` (`node_key`, `title`, `links` only)
- `public.public_graph_map` (locked bridge table; zero grants to `anon` or `authenticated`)

All existing RLS policies on `public.questions`, `public.custom_patterns`, `public.question_recordings`, `public.app_owner`, and the private `voice-notes` Storage bucket remain completely unchanged. Public visitors can never read notes, hints, code, URLs, difficulty, status, solve/revision dates, or voice recordings, and cannot modify anything.
