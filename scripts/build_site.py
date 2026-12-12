#!/usr/bin/env python3
"""Build the newsletter directory and RSS feed. Optional WebP thumbnails use Pillow."""

import argparse
import html
import io
import json
import re
import shutil
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from pathlib import Path
from string import Template
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET
from covers import prepare_covers

ROOT = Path(__file__).resolve().parent.parent
SITE_URL = "https://yeshan333.github.io/awesome-tech-weekly-zh"


def parse_md_link(text: str) -> tuple[str, str] | None:
    # README metadata can append a news badge after the link.
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text or "").strip()
    match = re.match(r"\[(.*?)\]\((.*)\)$", text)
    return (match[1], match[2]) if match else None


def safe_url(value: str) -> str:
    """Only emit web links; configuration data must never become executable markup."""
    try:
        parsed = urlsplit(value)
        return value if parsed.scheme in ("https", "http") and parsed.netloc else ""
    except ValueError:
        return ""


def parse_date(value: str) -> datetime | None:
    try:
        date = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return date.replace(tzinfo=date.tzinfo or timezone.utc).astimezone(timezone.utc)
    except (ValueError, TypeError, AttributeError):
        return None


def normalize(data: list, now: datetime) -> list:
    categories = []
    for index, category in enumerate(data):
        feeds = []
        for feed in category["feeds"]:
            home = parse_md_link(feed.get("link", ""))
            home_url = safe_url(home[1] if home else feed.get("link", ""))
            latest = parse_md_link(feed.get("latest_post", ""))
            latest_url = safe_url(latest[1]) if latest else ""
            has_article = bool(latest and latest_url and latest_url != home_url)
            date = parse_date(feed.get("published_date", "")) if has_article else None
            feeds.append({
                "name": feed.get("name", ""), "desc": feed.get("desc", ""),
                "issues": feed.get("issues"),
                "home": home_url, "url": latest_url if has_article else "",
                "title": latest[0] if has_article else "", "date": date,
                "cover_url": safe_url(feed.get("cover_url", "")),
                "cover_urls": [safe_url(url) for url in feed.get("cover_urls", []) if isinstance(url, str)] if isinstance(feed.get("cover_urls"), list) else [],
                "recent": bool(date and now - timedelta(days=7) <= date <= now),
                "category": category["category"], "category_id": f"category-{index}",
            })
        categories.append({"name": category["category"], "id": f"category-{index}", "feeds": feeds})
    return categories


def esc(value: str) -> str:
    return html.escape(str(value), quote=True)


def link(url: str, label: str, css: str = "", extra: str = "") -> str:
    if not url:
        return f'<span class="{css}">{label}</span>'
    return f'<a class="{css}" href="{esc(url)}" target="_blank" rel="noopener noreferrer" {extra}>{label}</a>'


def editorial_image(feed: dict) -> str:
    """Select a locally hosted topic illustration, independent of article scraping."""
    if feed["category"] == "AI":
        return "ai"
    if feed["category"] == "产品-体验-设计":
        return "discovery"
    if feed["category"] == "其他":
        return "community" if any(word in feed["name"].lower() for word in ("news", "新闻", "摘要")) else "discovery"
    return "systems"


def publish_thumbnail(source: Path, destination: Path, variants: dict) -> Path:
    """Publish 1x and 2x covers for the 309px shelf without changing the cache."""
    from PIL import Image, ImageOps

    try:
        with Image.open(source, formats=("JPEG", "PNG", "WEBP")) as image:
            if image.width * image.height <= 16_000_000 and not getattr(image, "is_animated", False):
                image = ImageOps.exif_transpose(image)
                height = min(310, image.width // 2, image.height)
                if height:
                    # Match the same centered 2:1 crop as object-fit: cover.
                    thumb = ImageOps.fit(image, (height * 2, height), method=Image.Resampling.LANCZOS)
                    encoded = io.BytesIO()
                    thumb.save(encoded, "WEBP", quality=84)
                    if encoded.tell() < source.stat().st_size:
                        output = destination.with_suffix(".webp")
                        output.write_bytes(encoded.getvalue())
                    else:
                        output = Path(shutil.copy2(source, destination))
                    if height > 155:
                        thumb.thumbnail((310, 155), Image.Resampling.LANCZOS)
                        compact = io.BytesIO()
                        thumb.save(compact, "WEBP", quality=84)
                        if compact.tell() < output.stat().st_size:
                            small = output.with_name(output.stem + "-1x.webp")
                            small.write_bytes(compact.getvalue())
                            root = destination.parent.parent
                            variants[output.relative_to(root).as_posix()] = small.relative_to(root).as_posix()
                    return output
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        # Older formats or invalid upstream files retain the browser's fallback.
        pass
    return Path(shutil.copy2(source, destination))


def book_pages(feed: dict) -> list[dict]:
    """Accept fresh or archived metadata, including pre-history README files."""
    raw = feed["issues"]
    pages = []
    seen = {feed["home"].rstrip("/")}
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        url, title = item.get("url"), item.get("title")
        if not isinstance(url, str) or not safe_url(url) or url.rstrip("/") in seen:
            continue
        if not isinstance(title, str) or not title.strip():
            continue
        seen.add(url.rstrip("/"))
        pages.append({"url": url, "title": title, "date": parse_date(item.get("published_date")),
                      "excerpt": item.get("excerpt") or ""})
    if not pages and feed["url"]:
        pages.append({"url": feed["url"], "title": feed["title"], "date": feed["date"], "excerpt": ""})
    return sorted(pages, key=lambda p: p["date"] or datetime.min.replace(tzinfo=timezone.utc), reverse=True)[:5]


def render_book(feed: dict, number: int) -> str:
    pages = book_pages(feed)
    name = esc(feed["name"])
    search = " ".join([feed["name"], feed["desc"], feed["category"], *[p["title"] for p in pages]])
    published = feed["date"].isoformat() if feed["date"] else ""
    status = '<span class="recent-mark"{}>近 7 天更新</span>'.format('' if feed["recent"] else ' hidden')
    home = link(feed["home"], '主页 ↗', 'home-link', f'data-test="feed-card-link" aria-label="{name}主页"')
    entries = []
    for page in pages:
        date = page["date"]
        stamp = f'<time datetime="{date.isoformat()}">{date:%Y.%m.%d}</time>' if date else ''
        title = link(page["url"], esc(page["title"]), "article-link")
        excerpt = f'<p>{esc(page["excerpt"])}</p>' if page["excerpt"] else ''
        entries.append(f'<li>{stamp}<h4>{title}</h4>{excerpt}</li>')
    archive = '存档 · ' if not feed["url"] and entries else ''
    label = f'{archive}{len(entries)} 页' if entries else '周刊简介'
    contents = f'<ol class="book-pages">{"".join(entries)}</ol>' if entries else '<p class="missing">暂无最新文章，可前往周刊主页阅读。</p>'
    return f'''<article class="feed-row" data-test="feed-card" data-category="{feed['category_id']}"
        data-search="{esc(search.lower())}" data-published="{published}" data-recent="{str(feed['recent']).lower()}">
        <button class="book-cover js-only binding-{number % 8}" type="button" aria-haspopup="dialog">
            <span class="book-topic">{esc(feed['category'])}</span>
            <span class="book-name">{name}</span>
            <svg class="book-art" viewBox="0 0 180 88" aria-hidden="true"><use href="#print-{number % 3}"/></svg>
            <span class="book-label">{label}<span>翻阅 <span aria-hidden="true">→</span></span></span>
        </button>
        <div class="book-info"><h3>{name}</h3><p class="feed-description">{esc(feed["desc"])}</p>{contents}</div>
        <div class="book-foot">{status}{home}</div>
    </article>'''


def build_html(data: list, now: datetime | None = None, covers: dict | None = None, variants: dict | None = None) -> str:
    now = now or datetime.now(timezone.utc)
    categories = normalize(data, now)
    feeds = [feed for cat in categories for feed in cat["feeds"]]
    articles = sorted((f for f in feeds if f["url"] and f["date"]), key=lambda f: f["date"], reverse=True)[:10]
    recent_count = sum(f["recent"] for f in feeds)
    nav = [f'<a class="nav-item" href="#directory" data-test="nav-item" data-category="all" data-count="{len(feeds)}" aria-current="true">全部周刊</a>']
    sections = []
    number = 0
    for cat in categories:
        nav.append(f'<a class="nav-item" href="#{cat["id"]}" data-test="nav-item" data-category="{cat["id"]}" data-count="{len(cat["feeds"])}">{esc(cat["name"])}</a>')
        rows = []
        for feed in cat["feeds"]:
            rows.append(render_book(feed, number))
            number += 1
        sections.append(f'''<section class="category" id="{cat['id']}"><div class="category-heading"><h2>{esc(cat['name'])}</h2><span class="category-count">{len(cat['feeds'])} 份周刊</span></div>{''.join(rows)}</section>''')

    featured = []
    illustrations = []
    for index, feed in enumerate(articles):
        # Avoid repeating an illustration in the same three-column spread.
        original = (covers or {}).get(feed['url'], {}).get('path')
        choices = (editorial_image(feed), "discovery", "community", "systems")
        topic = next(name for name in choices if name not in illustrations[-2:])
        illustrations.append(None if original else topic)
        fallback = f'images/{topic}.webp'
        cover = original or fallback
        compact = (variants or {}).get(cover)
        srcset = f' srcset="{esc(compact)} 1x, {esc(cover)} 2x"' if compact else ''
        loading = 'loading="eager" fetchpriority="high"' if index == 0 else 'loading="lazy"'
        featured.append(f'''<article class="featured-card" data-test="featured-card" data-active="{str(index == 0).lower()}">
            <div class="issue">
                <div class="issue-meta"><span>{esc(feed['category'])}</span>
                    <time datetime="{feed['date'].isoformat()}">{feed['date'].strftime('%Y.%m.%d')}</time>
                </div>
                <h2 class="issue-name">{esc(feed['name'])}</h2>
                <img class="featured-image" src="{esc(cover)}" data-fallback="{fallback}"{srcset} width="620" height="310" alt="" {loading} decoding="async">
                {link(feed['url'], esc(feed['title']), 'featured-title', f'title="{esc(feed["title"])}"')}
                <span class="issue-footer" aria-hidden="true">阅读本期 <span>↗</span></span>
            </div>
        </article>''')
    featured_html = f'''<section class="latest-section" data-test="hero" aria-labelledby="latestTitle">
        <div class="section-heading">
            <h1 id="latestTitle">新刊上架</h1>
            <div class="view-switch js-only" role="group" aria-label="新刊视图">
                <button type="button" aria-pressed="true" id="coverView" aria-controls="featuredTrack">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h7v16H3zm11 0h7v16h-7z"/></svg>封面
                </button>
                <button type="button" aria-pressed="false" id="listView" aria-controls="featuredTrack">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11"/></svg>列表
                </button>
            </div>
        </div>
        <div class="featured-track" data-test="featured" id="featuredTrack" tabindex="0" aria-labelledby="latestTitle">{''.join(featured)}</div>
        <div class="carousel-controls js-only">
            <span id="articlePosition" class="sr-only" aria-live="polite">1 / {len(featured)}</span>
            <button type="button" class="icon-button" id="previousArticle" data-test="carousel-prev" aria-label="上一篇"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H4m7-7-7 7 7 7"/></svg></button>
            <div id="articleDots" class="carousel-dots"></div>
            <button type="button" class="icon-button" id="nextArticle" data-test="carousel-next" aria-label="下一篇"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7"/></svg></button>
        </div>
        </section>''' if articles else ""
    replacements = {
        "theme": (ROOT / "template/site/theme.js").read_text(encoding="utf-8"),
        "total": str(len(feeds)), "category_total": str(len(categories)), "recent_total": str(recent_count),
        "generated": now.strftime("%Y-%m-%d %H:%M UTC"), "generated_iso": now.isoformat(),
        "navigation": "".join(nav), "categories": "".join(sections), "featured": featured_html,
    }
    return Template((ROOT / "template/site/index.html").read_text()).substitute(replacements)


def build_feed_xml(data: list, site_url: str = SITE_URL, now: datetime | None = None) -> str:
    now = now or datetime.now(timezone.utc)
    rss = ET.Element("rss", version="2.0")
    channel = ET.SubElement(rss, "channel")
    for key, value in {"title": "中文技术周刊精选 - awesome-tech-weekly-zh", "link": site_url,
                       "description": "汇聚各技术领域优质中文周刊的最新一期", "language": "zh-CN",
                       "lastBuildDate": format_datetime(now)}.items():
        ET.SubElement(channel, key).text = value
    feeds = [f for cat in normalize(data, now) for f in cat["feeds"] if f["url"]]
    feeds.sort(key=lambda f: f["date"] or datetime.min.replace(tzinfo=timezone.utc), reverse=True)
    for feed in feeds:
        item = ET.SubElement(channel, "item")
        for key, value in {"title": f'[{feed["category"]}] {feed["name"]} - {feed["title"]}',
                           "link": feed["url"], "description": feed["desc"]}.items():
            ET.SubElement(item, key).text = value
        ET.SubElement(item, "guid", isPermaLink="true").text = feed["url"]
        if feed["date"]:
            ET.SubElement(item, "pubDate").text = format_datetime(feed["date"])
    ET.indent(rss)
    return ET.tostring(rss, encoding="unicode", xml_declaration=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--feed-only", action="store_true")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "site")
    parser.add_argument("--site-url", default=SITE_URL)
    parser.add_argument("--fetch-covers", action="store_true", help="Fetch current issue images; otherwise reuse local cache")
    parser.add_argument("--optimize-images", action="store_true", help="Publish smaller shelf covers with Pillow")
    parser.add_argument("--force-cover-refresh", action="store_true", help="Recheck all current images without waiting for cache expiry")
    parser.add_argument("--cover-cache-dir", type=Path, default=ROOT / ".cover-cache")
    args = parser.parse_args()
    data = json.loads((ROOT / "README.json").read_text())
    now = datetime.now(timezone.utc)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir / "feed.xml").write_text(build_feed_xml(data, args.site_url, now), encoding="utf-8")
    if not args.feed_only:
        feeds = [feed for category in normalize(data, now) for feed in category['feeds']]
        variants = {}

        def publish(source, destination):
            if args.optimize_images:
                return publish_thumbnail(source, destination, variants)
            return shutil.copy2(source, destination)

        covers = prepare_covers(feeds, args.output_dir, args.cover_cache_dir,
                                refresh=args.fetch_covers or args.force_cover_refresh,
                                force=args.force_cover_refresh, publish=publish)
        for name in ("site.css", "site.js", "mark.svg"):
            shutil.copy2(ROOT / "template/site" / name, args.output_dir / name)
        shutil.copytree(ROOT / "template/site/fonts", args.output_dir / "fonts", dirs_exist_ok=True)
        (args.output_dir / "images").mkdir(exist_ok=True)
        for image in (ROOT / "template/site/images").glob("*.webp"):
            publish(image, args.output_dir / "images" / image.name)
        (args.output_dir / "index.html").write_text(build_html(data, now, covers, variants), encoding="utf-8")
        (args.output_dir / ".nojekyll").touch()
    print(f"Generated {'RSS' if args.feed_only else 'site and RSS'} at {args.output_dir}")


if __name__ == "__main__":
    main()
