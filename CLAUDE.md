# Notes for working on Ali Split

## Keep everything free
- The owner wants the app to cost nothing to run. Prefer free options every time, and say plainly
  before suggesting anything that could cost money.
- Hosting: prefer GitHub Pages (free, unlimited updates; the repo is public). The site was on
  Netlify's free plan, where every deploy uses monthly credits. If it is still on Netlify, batch
  changes into as few pushes to `main` as possible, and add `[skip netlify]` to commit messages that
  don't need to go live.
- Receipt reading uses Google Gemini's free tier through the `read-receipt` Supabase Edge Function,
  with the on-device reader as the fallback. Don't switch to a paid API.
- Database: Supabase free plan. Keep new tables and functions small.
