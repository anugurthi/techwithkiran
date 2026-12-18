# Tech with Kiran

A small static hub with three sections: **Resources** (free guides, roadmaps and projects), **Live Jobs** (tech roles in Ireland from the last 15 days, refreshed automatically) and **Sponsors** (employers issued Irish work permits, from official data). Built for Instagram Reel traffic. Plain HTML, Tailwind via CDN and vanilla JS, no framework. Hosted on GitHub Pages.

Sections have their own links: `#resources` (default), `#jobs` and `#sponsors`.

**Live:** https://anugurthi.github.io/techwithkiran/

## Adding a file

1. Drop the file into `uploads/<Category>/`, for example `uploads/AWS/iam-cheatsheet.pdf`.
2. Commit and push:
   ```bash
   git add . && git commit -m "add iam cheatsheet" && git push
   ```
3. GitHub Actions runs `node build.js` and redeploys. The site updates in about a minute.

- The **folder name is the category**. A new folder becomes a new filter pill automatically.
- The **title** comes from the filename (`aws-iam-cheatsheet.pdf` becomes "AWS IAM Cheatsheet").
- A file added in the last 14 days gets a **NEW** badge automatically. Mark one file `"featured": true` in `meta.json` to show it on top as **Start here**.
- Supported types: `pdf`, `docx`, `doc`, `xlsx`, `xls`, `csv`, `pptx`, `ppt`, `zip`, `txt`, `md`.
- PDFs preview directly. Office files preview through Microsoft's online viewer (public URL only). Download works for everything.

### Optional details

Add a description, tags, a featured flag or a date for any file in `uploads/meta.json`, keyed by its path inside `uploads/`:

```json
{
  "AWS/iam-cheatsheet.pdf": {
    "title": "AWS IAM Cheatsheet",
    "description": "Policies, roles and least privilege on one page.",
    "featured": false,
    "tags": ["iam", "security"],
    "dateAdded": "2026-12-15"
  }
}
```

Files without an entry still show up.

## Live Jobs

`scripts/fetch-jobs.mjs` (Node, no dependencies, no API keys) writes `data/jobs.json`. The browser only ever reads that file and never calls a job API.

- **Jobicy** (`https://jobicy.com/api/jobs?geo=ireland`): remote roles open to Ireland, shown as "Remote, open to Ireland". Jobicy is credited on the page, and Apply goes to the Jobicy listing URL from the feed (direct employer links need a paid Jobicy key).
- **Employer career boards** listed in `data/companies.json`, only jobs located in the Republic of Ireland (never Northern Ireland). Four systems are supported. To add a company, open its public feed, confirm it returns jobs in Ireland for the right company, then add `{ "token", "name" }` under the matching key:
  - `greenhouse`: `https://boards-api.greenhouse.io/v1/boards/<token>/jobs`
  - `ashby`: `https://api.ashbyhq.com/posting-api/job-board/<token>`
  - `lever`: `https://api.lever.co/v0/postings/<token>?mode=json`
  - `smartrecruiters`: `https://api.smartrecruiters.com/v1/companies/<token>/postings?country=ie`
  Do not guess tokens. Companies on other systems (Workday, SuccessFactors, custom sites) are not fetched.
- The Live Jobs tab has a location switch (All / In Ireland / Remote). Filters are shareable, for example `#jobs?loc=ie&f=devops`.
- Only jobs posted in the last 15 days are kept, and only tech roles (title rules in the script), duplicates and expired jobs are removed, and no descriptions are stored.
- If a source fails, its previous jobs are kept. `jobs.json` is only rewritten when something changed.
- The page warns if the data is more than 48 hours old.

`.github/workflows/fetch-jobs.yml` runs every 8 hours (and on manual trigger), commits `data/jobs.json` only if it changed, then starts the Pages deploy. It starts the deploy explicitly because commits made with the built-in token do not trigger other workflows.

Run it by hand: `node scripts/fetch-jobs.mjs` (add `--dry` to preview without writing).

## Visa Sponsors

The Sponsors tab shows a **Careers** link for employers listed in `data/careers.json` (about 85 well-known employers, 212 legal entity names). URLs were checked for reachability on 2026-12-18. To add one, add an entry with the official page and the exact employer names from `data/permits/sponsors.json`.

Built from the official employment-permit statistics published by the Department of Enterprise, Tourism and Employment (DETE).

- `scripts/update_permits.py` (Python, needs `openpyxl`) downloads each year's four spreadsheets (companies, sectors, counties, nationalities), merges spelling variants of the same employer, and validates everything against the files' own Grand Totals. If anything looks wrong it writes nothing. Output goes to `data/permits/`.
- `scripts/build-sponsors.mjs` turns that into two small files the page loads: `summary.json` (first paint, charts) and `sponsors.json` (employer list, loaded only when the tab opens). The raw `companies.json` (3 MB) is never sent to visitors.
- `.github/workflows/update-permits.yml` runs on the 5th of every month and on manual trigger, commits only if the data changed, then starts the Pages deploy.
- Run it by hand: `pip install -r scripts/requirements.txt && python scripts/update_permits.py && node scripts/build-sponsors.mjs`.
- On **Live Jobs**, each job from an employer in the permit data gets a **Visa sponsor** chip, and there is a Visa sponsors filter. Matching is exact on the normalised company name, plus the hand-checked list in `data/sponsor-aliases.json` (for example Fin = Intercom R&D). There is deliberately no fuzzy matching, so "Polar" never matches "Polar Express Refrigerated Logistics". To add a company, confirm its name in `data/permits/sponsors.json` first.
- The chip means the employer was issued permits in the data. It does not mean they sponsor every role.

## LinkedIn, Indeed and Glassdoor

None of them offers a public jobs or reviews API, and scraping breaks their terms, so the site only links out: the Live Jobs tab has LinkedIn and Indeed searches that follow the current filter, and each job and sponsor row has a Glassdoor "Reviews" link for that company.

## Job alerts (Google sign-in)

Optional. Visitors tick a consent box, sign in with Google, and their email and name are added to a Google Sheet that only you can open. No database or server to run. The whole site stays open, and the signup box stays hidden until you finish this setup.

1. **Google Sheet:** create a new Google Sheet. Open **Extensions → Apps Script**, replace the contents of `Code.gs` with `apps-script/Code.gs` from this repo.
2. **Google Cloud:** at https://console.cloud.google.com create a project, then **APIs & Services → OAuth consent screen** (External, add your app name and email), then **Credentials → Create credentials → OAuth client ID → Web application**. Under *Authorized JavaScript origins* add `https://anugurthi.github.io` (and `http://localhost:8000` for testing). Copy the client ID.
3. Paste that client ID into `CLIENT_ID` at the top of `Code.gs`.
4. In Apps Script: **Deploy → New deployment → Web app**. Execute as **Me**, access **Anyone**. Authorise when asked, and copy the web app URL (ends in `/exec`).
5. In `index.html`, set `GOOGLE_CLIENT_ID` and `ALERTS_ENDPOINT` to those two values, then push.

The script verifies Google's token itself (right client ID, verified email, not expired), so nobody can add an email they don't own. If you change `Code.gs` later, use **Deploy → Manage deployments → Edit → New version**.

Privacy: `privacy.html` explains what is collected. It is a plain-language starter, not legal advice. For EU visitors, keep the consent box, honour deletion requests by removing the row from the Sheet, and only email people who signed up.

## Run locally

```bash
node build.js --watch        # index uploads/ and re-index on every change
node scripts/fetch-jobs.mjs  # refresh data/jobs.json (optional)
python3 -m http.server 8000  # in a second terminal
```

Open http://localhost:8000. Opening `index.html` directly (file://) won't work, because the page fetches JSON files.

## Deep links

Send followers to a filtered view:

- `?category=AWS`
- `?q=kubernetes`
- `?q=exam&category=aws` (combined, category is case-insensitive)

## Passcode gate (optional)

In `index.html`, set `REQUIRE_PASSCODE = true` and change `PASSCODE`. It locks the Resources tab only; Live Jobs is never gated. Unlocked state is stored in `localStorage`.

This is a front-end speed bump, not security. The keyword and file URLs are visible in the page source, and anything in this repo is public if the repo is public.

## Project layout

```
index.html                    the whole site (UI, tabs, logic). Tabs are defined in the TABS array.
build.js                      scans uploads/ and writes resources.json (no dependencies)
resources.json                generated index, rebuilt on every deploy
uploads/                      your files, one subfolder per category
uploads/meta.json             optional titles, descriptions, tags, featured flag
scripts/fetch-jobs.mjs        job fetcher (Jobicy + Greenhouse, Ashby, Lever, SmartRecruiters), tags visa sponsors
scripts/update_permits.py     downloads and validates the DETE permit statistics
scripts/build-sponsors.mjs    builds the small files the Sponsors tab loads
data/permits/                 permit data (generated)
data/sponsor-aliases.json     hand-checked company name matches
data/companies.json           employer job boards to read
data/careers.json             official careers pages for the top sponsors (hand-checked)
data/jobs.json                generated job list (committed by the Action)
.github/workflows/pages.yml       builds and deploys to GitHub Pages on push to main
.github/workflows/fetch-jobs.yml  refreshes jobs every 8 hours
.github/workflows/update-permits.yml  refreshes permit data monthly
```

## Deploy setup (one time)

Repo **Settings → Pages → Source → GitHub Actions**. The repo must be public for free Pages hosting.

Also check **Settings → Actions → General → Workflow permissions**. The jobs workflow declares its own permissions, but a repo or organisation policy set to "read-only" can still block its commit. If `main` is a protected branch, allow `github-actions[bot]` to push to it.
