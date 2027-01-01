DSA patterns mindmap (Owner-Only Private Edition)

Your questions, notes, code, and progress are stored securely in Supabase Postgres
behind owner-only authentication and strict Row Level Security (RLS).

Setup:
1. Follow SUPABASE_SETUP.md to create your Supabase project, owner account,
   disable public signups, run supabase/schema.sql, and enable the Auth Hook.
2. Add your public Supabase URL and public anon/publishable key to config.js
   (never put your service_role / secret key in frontend code).
3. Serve the folder over HTTP/HTTPS (e.g., GitHub Pages, Netlify, Vercel,
   or `python -m http.server 8080`) and sign in with your authorized account.

Fonts and Supabase Auth require an internet connection.
