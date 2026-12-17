# Deploying Quasonym and getting ad-network ready

A strict checklist for shipping this workspace as a real publication.

## 1. Code health (already passing)

- Zero console errors on home, article, markets and category routes.
- No duplicate IDs, no nested links/buttons, every image has alt text, one `h1` per view.
- No "News" labels; the only match is the Newsreader typeface name.
- All 23 explainers are 600-900 words with native tables, lists and quotes.
- Policy pages are real, crawlable HTML: `about.html`, `editorial-standards.html`, `privacy.html`, `terms.html`, `cookies.html`, `disclaimer.html`, `contact.html`.
- `robots.txt` allows crawling.

## 2. Production build (do before launch)

The site currently loads `@tailwindcss/browser` from a CDN. That is a **development** runtime: it compiles CSS in the visitor's browser (slower first paint, larger download). For production:

```bash
npm init -y
npm install -D tailwindcss @tailwindcss/cli
npx @tailwindcss/cli -i ./input.css -o ./tailwind.build.css --minify
```

Then remove the CDN script from `index.html` and link `tailwind.build.css` before `styles.css`.
(`input.css` only needs `@import "tailwindcss";` plus a `@source` glob for `index.html`, `app.js` and `components/`.)

Also move the other CDN libraries to pinned local copies if you want a fully self-hosted build:
`lucide`, `lightweight-charts` and `supabase-js`.

## 3. Domain and hosting

### GitHub Pages + your domain `lychheangaidev.com`

The site is already configured for this domain (canonical tags, `CNAME`, sitemap and RSS feed).

1. Create a public GitHub repository (for example `quasonym`) and upload the contents of this folder to the root of `main` (GitHub's web uploader works - no git install needed).
2. **Settings → Pages → Build and deployment**: branch `main`, folder `/ (root)`, **Save**. The site is served at `https://YOUR-USERNAME.github.io/quasonym/` immediately.
3. **Custom domain**: in the same Pages settings, enter `lychheangaidev.com` and **Save** (the included `CNAME` file keeps it set).
4. **DNS at your registrar**:
   - Apex domain `lychheangaidev.com` → four `A` records:
     `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`
   - Optional `www` → `CNAME` record pointing to `YOUR-USERNAME.github.io`.
5. Wait for the DNS check, then tick **Enforce HTTPS** in the Pages settings.
6. Submit `https://lychheangaidev.com/sitemap.xml` in Google Search Console and Bing Webmaster Tools.

Regenerate the sitemap and feed whenever you publish (they are already generated for this domain):

```bash
python seo.py --domain https://lychheangaidev.com
```

Notes for ad networks: your own domain on GitHub Pages looks like any normal site - reviewers see `lychheangaidev.com`, not `github.io`. Everything they check (policy pages, contact, original content, ads.txt at the root) works on GitHub Pages.

### What is already wired for search and sharing
- Per-article `<title>`, meta description, Open Graph and Twitter tags, plus `Article` JSON-LD injected when an explainer opens.
- `WebSite` + `Organization` structured data in `index.html`.
- Static policy pages with their own titles and descriptions.
- A `404.html` page for static hosts.

## 4. Adsterra review readiness

| Requirement | Status |
| --- | --- |
| Public site on a real domain | Domain configured (`lychheangaidev.com`) - deploy to GitHub Pages |
| Original, substantial content | Ready (23 long-form explainers) |
| Privacy policy, terms, cookies, contact, about | Ready (static pages) |
| Working contact address | `desk@quasonym.com` - make sure the mailbox exists |
| No adult / violence / hate / gambling / pirated content | Ready |
| No fake or deceptive functionality | Fixed (fake sign-in removed, newsletter copy made honest) |
| Clearly labeled simulated data | Ready (all market widgets say simulated/delayed) |
| Some real traffic | Needed - ad networks rarely approve empty new domains |
| `ads.txt` / verification file | Add the line Adsterra gives you **after** approval |

## 5. Optional upgrades

- Connect the real Supabase database for shared comments (see `SETUP_REAL_DB.md`).
- Replace the ad placeholder boxes with your Adsterra tags once approved.
- Add a newsletter provider (Buttondown, Mailchimp, Resend) to actually send the weekly briefing.
