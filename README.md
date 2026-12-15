# Kiran's Digital Resource Vault

A static "resource vault" site for sharing free PDFs, roadmaps and checklists (built for Instagram Reel traffic). Plain HTML, Tailwind via CDN and vanilla JS. Hosted on GitHub Pages.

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
- Supported types: `pdf`, `docx`, `doc`, `xlsx`, `xls`, `csv`, `pptx`, `ppt`, `zip`, `txt`, `md`.
- PDFs preview directly. Office files preview through Microsoft's online viewer (public URL only). Download works for everything.

### Optional details

Add a description, badge, tags or date for any file in `uploads/meta.json`, keyed by its path inside `uploads/`:

```json
{
  "AWS/iam-cheatsheet.pdf": {
    "title": "AWS IAM Cheatsheet",
    "description": "Policies, roles and least privilege on one page.",
    "badge": "NEW",
    "tags": ["iam", "security"],
    "dateAdded": "2026-12-15"
  }
}
```

Badges: `NEW` or `POPULAR`. Files without an entry still show up.

## Run locally

```bash
node build.js --watch        # index uploads/ and re-index on every change
python3 -m http.server 8000  # in a second terminal
```

Open http://localhost:8000. Opening `index.html` directly (file://) won't work, because the page fetches `resources.json`.

## Deep links

Send followers to a filtered view:

- `?category=AWS`
- `?q=kubernetes`
- `?q=exam&category=aws` (combined, category is case-insensitive)

## Passcode gate (optional)

In `index.html`, set `REQUIRE_PASSCODE = true` and change `PASSCODE`. Unlocked state is stored in `localStorage`.

This is a front-end speed bump, not security. The keyword and file URLs are visible in the page source, and anything in this repo is public if the repo is public.

## Project layout

```
index.html                    the whole site (UI + logic)
build.js                      scans uploads/ and writes resources.json (no dependencies)
resources.json                generated index, rebuilt on every deploy
uploads/                      your files, one subfolder per category
uploads/meta.json             optional titles, descriptions, badges, tags
.github/workflows/pages.yml   builds and deploys to GitHub Pages on push to main
```

## Deploy setup (one time)

Repo **Settings → Pages → Source → GitHub Actions**. The repo must be public for free Pages hosting.
