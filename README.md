# Ali Split: split trip costs, no sign-up

Ali Split is a small web app for splitting costs in a group. Nobody needs an account. You start a group,
send its link to your friends, and everyone adds what they paid. Ali Split keeps running balances and
nets everything out so each person makes at most one payment.

- **Every group is private to its link.** Each group gets a random 22-character link. Someone with the
  link can see and edit that group only. They can't see or find any other group.
- **New trip, fresh start.** Make a new group for each trip. People from the second trip never see the first.
- **Works on any phone.** Open it in Safari or Chrome. To get an app icon, use *Add to Home Screen*.
- **Breakdowns:** tap a person to see what they paid, their share of each expense and who they owe;
  tap an expense to see how it was split.
- **Receipts:** add a photo of the receipt, and Ali Split reads the items and total from it (on the phone
  itself, nothing is sent to an outside service). Tap who had each item; shared items split evenly and tax
  and tip are shared in proportion. Photos are kept with the expense for everyone in the group to see.
- **Splits:** equally, exact amounts, percentages, shares or by item. Records settle-up payments, has undo, and
  copies a settle-up summary you can paste into the group chat.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The whole app |
| `config.js` | Where your database address goes (step 2) |
| `schema.sql` | Database setup, pasted once into Supabase (step 1) |
| `supabase/functions/read-receipt/` | Optional: reads receipt photos with Google Gemini, free (see step 4) |
| `ocr/` | The receipt reader ([Tesseract.js](https://github.com/naptha/tesseract.js), Apache 2.0 licence) |
| `manifest.webmanifest`, `sw.js`, `icon-*.png` | Let phones install it like an app and open it offline |

If `config.js` is left empty, the app runs in **demo mode**: it works, but groups are saved on that
one device only. That's handy for trying it out.

## Setup (about 10 minutes, free)

### 1. Create the database (Supabase)

1. Make a free account at **supabase.com** and click **New project**. Pick any name, set a database
   password and choose the region closest to you.
2. When the project is ready, open **SQL Editor → New query**, paste in all of `schema.sql`, and
   click **Run**. You should see "Success. No rows returned".

### 2. Connect the app to it

1. In Supabase, open **Project Settings → API** (in some versions it's under **Data API**/**API Keys**).
2. Copy the **Project URL** and the **anon public** key into `config.js`:

```js
window.TALLY_CONFIG = {
  supabaseUrl: "https://abcdefgh.supabase.co",
  supabaseAnonKey: "eyJhbGciOi..."
};
```

The anon key is designed to be public. The database lets it call only the five functions in
`schema.sql`, and each one needs a group's link id. Never put the **service_role** key here.

### 3. Put it on the web

Any static host works; there's no build step. The simplest free option is **GitHub Pages**, which has
no limit on updates:

1. Put this folder in a public GitHub repository.
2. In the repository, open **Settings → Pages**. Under **Build and deployment**, choose
   **Deploy from a branch**, pick `main` and `/ (root)`, and click **Save**.
3. After a minute or two the app is at `https://<your-username>.github.io/<repository-name>/`.
   Every push to `main` updates it.

Netlify, Vercel and Cloudflare Pages also work. Netlify's free plan counts each update against a
monthly allowance, so frequent updates can pause it until the next month.

### 4. Optional: read receipts with AI (free, Google Gemini)

Without this, receipts are read on the phone, which often misses lines on real photos. With it, the photo goes to Google's Gemini through your Supabase project, so your key never sits in the app. Gemini's free tier needs no card. On the free tier Google may use what's sent to improve its products. If the free daily allowance runs out, the app reads on the phone instead; nobody is charged.

1. Get a free key: go to [aistudio.google.com](https://aistudio.google.com), sign in with Google, click **Get API key**, then **Create API key**. Copy it.
2. In Supabase, open **Edge Functions > Secrets**, add a secret named `GEMINI_API_KEY` and paste the key as its value.
3. Open **Edge Functions > Deploy a new function > Via editor**. Name it `read-receipt`, replace the sample code with everything in `supabase/functions/read-receipt/index.ts`, and deploy.
4. In the function's settings, turn **off** "Verify JWT" (also called "Enforce JWT verification") and save. The app uses the publishable key, which isn't a JWT; the function checks the group itself.
5. Run `schema.sql` again in the SQL Editor (it adds a limit of 40 reads per group a day). It's safe to re-run.

The function tries `gemini-flash-latest`, then `gemini-flash-lite-latest` if that one is busy or out of free requests. To use other models, add a secret `GEMINI_MODELS` with names separated by commas. If the function is missing or the key is wrong, the app quietly reads receipts on the phone instead.

## Using it on a trip

1. Open your site, tap **Start a new group**, enter your name and your friends' names.
2. Tap **Share link** and send it to the group chat.
3. Each person opens it, picks **I am …**, and logs what they pay as they go.
4. At the end, use **Settle up**. When someone pays, tap **Mark as paid**.
5. Next trip: **Start a new group** again. Everyone gets a new link that has nothing to do with the old trip.

On the home screen, **Groups on this device** lists only groups opened on that phone. Tap × to hide one.
**Edit group → Delete group** deletes it for everyone.

## Things to know

- **Anyone with a link can edit that group**, so only share it with the group. That's the trade-off
  for not having accounts.
- **Supabase free projects pause after about a week of no use.** Your data is kept. Open the project at
  supabase.com and click **Restore**. While you're using it on a trip, this won't happen.
- Changes from other people show up within about 8 seconds, and right away when you switch back to the app.
- The app opens offline, but adding expenses needs a connection. It will tell you if something wasn't saved.
