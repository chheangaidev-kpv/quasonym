#!/usr/bin/env python3
"""Generate sitemap.xml and feed.xml for the live domain.

    python seo.py --domain https://your-domain.com

Run it after deploying (and again after publishing new explainers), then upload
the generated files. Standard library only.
"""

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parent
ARTICLES_PATH = ROOT / "data" / "articles.json"

STATIC_PAGES = [
    "",
    "about.html",
    "editorial-standards.html",
    "privacy.html",
    "terms.html",
    "cookies.html",
    "disclaimer.html",
    "contact.html",
]


def english(value, default=""):
    if isinstance(value, dict):
        return value.get("en") or next(iter(value.values()), default)
    return value or default


def main():
    parser = argparse.ArgumentParser(description="Generate sitemap.xml and feed.xml")
    parser.add_argument("--domain", required=True, help="https://your-domain.com")
    args = parser.parse_args()

    base = args.domain.rstrip("/")
    articles = json.loads(ARTICLES_PATH.read_text(encoding="utf-8"))

    urls = "\n".join(
        f"  <url><loc>{escape(base + '/' + page)}</loc></url>" for page in STATIC_PAGES
    )
    (ROOT / "sitemap.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"{urls}\n"
        "</urlset>\n",
        encoding="utf-8",
    )

    items = []
    newest = datetime(2026, 1, 1, tzinfo=timezone.utc)
    for article in articles:
        title = english(article.get("title"), article.get("id", "Explainers"))
        deck = english(article.get("deck"))
        try:
            published = datetime.fromisoformat(str(article.get("publishedAt", "")).replace("Z", "+00:00"))
        except ValueError:
            published = datetime.now(timezone.utc)
        newest = max(newest, published)
        items.append(
            "    <item>\n"
            f"      <title>{escape(title)}</title>\n"
            f"      <link>{escape(base + '/#/article/' + article.get('id', ''))}</link>\n"
            f"      <guid isPermaLink=\"false\">quasonym:{escape(article.get('id', ''))}</guid>\n"
            f"      <pubDate>{published.strftime('%a, %d %b %Y %H:%M:%S +0000')}</pubDate>\n"
            f"      <description>{escape(deck)}</description>\n"
            "    </item>"
        )

    (ROOT / "feed.xml").write_text(
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n'
        "  <channel>\n"
        "    <title>QUASONYM (QSN) - AI, Markets &amp; Financial Explainers</title>\n"
        f"    <link>{escape(base)}/</link>\n"
        "    <description>Independent explainers on AI, markets, business and personal finance.</description>\n"
        "    <language>en</language>\n"
        f"    <lastBuildDate>{newest.strftime('%a, %d %b %Y %H:%M:%S +0000')}</lastBuildDate>\n"
        f"    <atom:link href=\"{escape(base)}/feed.xml\" rel=\"self\" type=\"application/rss+xml\"/>\n"
        + "\n".join(items) + "\n"
        "  </channel>\n"
        "</rss>\n",
        encoding="utf-8",
    )

    print(f"Wrote sitemap.xml ({len(STATIC_PAGES)} pages) and feed.xml ({len(articles)} items) for {base}")


if __name__ == "__main__":
    main()
