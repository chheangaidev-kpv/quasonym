#!/usr/bin/env python3
"""Quasonym daily publisher.

Adds a new article to data/articles.json without touching any HTML.

Usage
-----
    python publish.py                # guided prompts
    python publish.py --json         # paste a JSON block (ChatGPT / Claude output)
    python publish.py --json draft.json

Only the Python standard library is required.
"""

import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ARTICLES_PATH = ROOT / "data" / "articles.json"

CATEGORIES = ["ai", "markets", "business", "finance", "science", "trending"]

# Curated Unsplash photography per desk (override with --image or the JSON "image" field).
CATEGORY_IMAGES = {
    "ai": "https://images.unsplash.com/photo-1498050108023-c5249f4df085?auto=format&fit=crop&w=1000&q=80",
    "markets": "https://images.unsplash.com/photo-1611974789855-9c2a0a7236a3?auto=format&fit=crop&w=1000&q=80",
    "business": "https://images.unsplash.com/photo-1460925895917-afdab827c52f?auto=format&fit=crop&w=1000&q=80",
    "finance": "https://images.unsplash.com/photo-1579621970563-ebec7560ff3e?auto=format&fit=crop&w=1000&q=80",
    "science": "https://images.unsplash.com/photo-1532187863486-abf9dbad1b69?auto=format&fit=crop&w=1000&q=80",
    "trending": "https://images.unsplash.com/photo-1504711434969-e33886168f5c?auto=format&fit=crop&w=1000&q=80",
}

YOUTUBE_RE = re.compile(r"(?:youtu\.be/|v=|/embed/|/shorts/|/live/)([A-Za-z0-9_-]{11})")


def say(message=""):
    """Print without crashing on legacy Windows consoles."""
    try:
        print(message)
    except UnicodeEncodeError:
        print(message.encode("ascii", "replace").decode("ascii"))


def ask(prompt, default=""):
    suffix = f" [{default}]" if default else ""
    value = input(f"{prompt}{suffix}: ").strip()
    return value or default


def ask_block(prompt):
    """Read lines until a blank line. Returns a list of non-empty lines."""
    say(f"{prompt} (finish with an empty line):")
    lines = []
    while True:
        line = input()
        if not line.strip():
            break
        lines.append(line.strip())
    return lines


def youtube_id(value):
    value = (value or "").strip()
    if not value:
        return ""
    match = YOUTUBE_RE.search(value)
    if match:
        return match.group(1)
    return value if re.fullmatch(r"[A-Za-z0-9_-]{11}", value) else ""


def slugify(text):
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:60] or "story"


def word_count(paragraphs):
    return sum(len(p.split()) for p in paragraphs)


def load_articles():
    if not ARTICLES_PATH.exists():
        return []
    # utf-8-sig tolerates files saved with a BOM by Windows editors.
    with ARTICLES_PATH.open(encoding="utf-8-sig") as handle:
        data = json.load(handle)
    if not isinstance(data, list):
        raise SystemExit("data/articles.json must contain a JSON array.")
    return data


def save_articles(articles):
    ARTICLES_PATH.parent.mkdir(parents=True, exist_ok=True)
    with ARTICLES_PATH.open("w", encoding="utf-8", newline="\n") as handle:
        json.dump(articles, handle, ensure_ascii=False, indent=2)
        handle.write("\n")


def unique_id(base, existing):
    slug = base
    index = 2
    taken = {a.get("id") for a in existing}
    while slug in taken:
        slug = f"{base}-{index}"
        index += 1
    return slug


def normalize(raw, existing):
    """Turn a loose dict (from prompts or pasted JSON) into a Quasonym article."""
    title = raw.get("title") or "Untitled Quasonym story"
    if isinstance(title, dict):
        title = title.get("en") or next(iter(title.values()), "Untitled Quasonym story")

    category = (raw.get("category") or raw.get("primaryCat") or "ai").lower()
    if category not in CATEGORIES:
        category = "ai"

    deck = raw.get("deck") or raw.get("summary") or ""
    if isinstance(deck, dict):
        deck = deck.get("en") or next(iter(deck.values()), "")

    body = raw.get("body") or raw.get("paragraphs") or []
    if isinstance(body, dict):
        body = body.get("en") or next(iter(body.values()), [])
    if isinstance(body, str):
        body = [p.strip() for p in re.split(r"\n\s*\n|\n", body) if p.strip()]

    takeaways = raw.get("takeaways") or []
    if isinstance(takeaways, dict):
        takeaways = takeaways.get("en") or next(iter(takeaways.values()), [])
    if isinstance(takeaways, str):
        takeaways = [t.strip(" -•") for t in takeaways.splitlines() if t.strip()]

    now = datetime.now(timezone.utc).replace(microsecond=0)
    published_at = raw.get("publishedAt") or now.isoformat().replace("+00:00", "Z")
    try:
        date_label = datetime.fromisoformat(published_at.replace("Z", "+00:00")).strftime("%b %d, %Y")
    except ValueError:
        date_label = now.strftime("%b %d, %Y")

    cats = raw.get("cats") or [category]
    if not isinstance(cats, list):
        cats = [category]

    article = {
        "id": unique_id(slugify(raw.get("id") or title), existing),
        "primaryCat": category,
        "cats": [c for c in dict.fromkeys([category, *cats]) if c in CATEGORIES],
        "readMin": raw.get("readMin") or max(1, round(word_count(body) / 200) or len(takeaways) + 1),
        "author": raw.get("author") or "Quasonym Research Desk",
        "published": raw.get("published") or f"Just now · {date_label}",
        "publishedAt": published_at,
        "image": raw.get("image") or CATEGORY_IMAGES[category],
        "caption": raw.get("caption") or deck,
        "title": {"en": title},
        "deck": {"en": deck},
        "takeaways": takeaways,
        "pullQuote": raw.get("pullQuote") or (takeaways[0] if takeaways else ""),
        "body": body,
    }

    embed = youtube_id(raw.get("youtubeEmbedId") or raw.get("youtube") or raw.get("youtubeUrl"))
    if embed:
        article["youtubeEmbedId"] = embed
    return article


def show(article):
    say("")
    say("--- Preview ---------------------------------------------")
    say(f"  Title     : {article['title']['en']}")
    say(f"  Category  : {article['primaryCat']}  ({article['readMin']} min read)")
    say(f"  Published : {article['publishedAt']}")
    say(f"  YouTube   : {article.get('youtubeEmbedId', '-')}")
    say(f"  Takeaways : {len(article['takeaways'])}   Paragraphs: {len(article['body'])}")
    say("---------------------------------------------------------")


def interactive_article(existing):
    say("")
    say("Quasonym daily publisher")
    say("========================")
    title = ask("Headline")
    if not title:
        raise SystemExit("A headline is required.")

    say("Category: " + "  ".join(f"{i + 1}) {c}" for i, c in enumerate(CATEGORIES)))
    choice = ask("Choose 1-6 or type the category", "1")
    category = CATEGORIES[int(choice) - 1] if choice.isdigit() and 1 <= int(choice) <= len(CATEGORIES) else choice.lower()
    if category not in CATEGORIES:
        category = "ai"

    youtube = ask("YouTube URL or video ID (optional)")
    summary = ask("Summary / deck")
    takeaways = ask_block("Smart Brevity takeaways, one per line")
    body = ask_block("Article paragraphs, one per line")

    return normalize({
        "title": title,
        "category": category,
        "youtube": youtube,
        "deck": summary,
        "takeaways": takeaways,
        "body": body,
    }, existing)


def read_json_block(source):
    if source and Path(source).exists():
        return json.loads(Path(source).read_text(encoding="utf-8-sig"))
    say("Paste a JSON object or array, then press Ctrl+Z (Windows) or Ctrl+D and Enter:")
    return json.loads(sys.stdin.read().lstrip("\ufeff"))


def main(argv):
    articles = load_articles()
    new_articles = []

    if "--json" in argv:
        args = [a for a in argv[1:] if a != "--json"]
        payload = read_json_block(args[0] if args else "")
        entries = payload if isinstance(payload, list) else [payload]
        for entry in entries:
            if isinstance(entry, dict):
                new_articles.append(normalize(entry, articles + new_articles))
    else:
        new_articles.append(interactive_article(articles))
        while ask("Add another article? (y/N)", "n").lower().startswith("y"):
            new_articles.append(interactive_article(articles + new_articles))

    for article in new_articles:
        show(article)

    if not ask("Write to data/articles.json? (Y/n)", "y").lower().startswith(("y", "")):
        say("Cancelled. Nothing written.")
        return

    articles = new_articles + articles
    save_articles(articles)
    say(f"\nSaved {len(new_articles)} article(s). data/articles.json now holds {len(articles)} stories.")
    say("Next: reload http://localhost:8765 or deploy the folder to Cloudflare Pages.")


if __name__ == "__main__":
    main(sys.argv)
