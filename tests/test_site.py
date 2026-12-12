"""Newsletter metadata must remain correct when rendered as a website or RSS."""

import importlib.util
import json
import re
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).parents[1] / "scripts"))
spec = importlib.util.spec_from_file_location("build_site", Path(__file__).parents[1] / "scripts/build_site.py")
site = importlib.util.module_from_spec(spec)
spec.loader.exec_module(site)
NOW = datetime(2026, 10, 22, 0, 0, tzinfo=timezone.utc)


def dataset(**fields):
    return [{"category": "AI", "feeds": [{
        "name": "测试周刊", "desc": "真实的周刊描述", "link": "[主页](https://example.com)",
        "latest_post": "[一期文章](https://example.com/post)", "published_date": "2026-10-21T00:00:00Z",
        **fields,
    }]}]


class NewsletterPublishingTests(unittest.TestCase):
    @unittest.skipUnless(importlib.util.find_spec("PIL"), "WebP build requires Pillow")
    def test_responsive_covers_preserve_cache_and_publish_both_density_variants(self):
        from PIL import Image
        from covers import EXTRACTOR_VERSION

        url = "https://example.com/post"
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp) / "site"
            out.mkdir()
            original = Path(temp) / ("a" * 24 + ".png")
            Image.new("RGB", (1200, 720), "navy").save(original)
            source = original.read_bytes()
            entry = {"file": original.name, "extractor_version": EXTRACTOR_VERSION}
            (Path(temp) / "manifest.json").write_text(json.dumps({url: entry}))
            variants = {}
            covers = site.prepare_covers([{"url": url}], out, Path(temp),
                                         publish=lambda src, dst: site.publish_thumbnail(src, dst, variants))
            full = covers[url]["path"]
            compact = variants[full]
            rendered = site.build_html(dataset(), NOW, covers, variants)
            self.assertIn(f'srcset="{compact} 1x, {full} 2x"', rendered)
            for path, size in [(compact, (310, 155)), (full, (620, 310))]:
                with Image.open(out / path) as image:
                    image.load()
                    self.assertEqual((image.format, image.size), ("WEBP", size))
                self.assertLess((out / path).stat().st_size, len(source))
            self.assertEqual(source, original.read_bytes())
            site.prepare_covers([], out, Path(temp))
            self.assertFalse((out / full).exists())
            self.assertFalse((out / compact).exists())

    def test_book_pages_are_distinct_safe_and_not_added_to_latest_rss(self):
        issues = [{"title": f"第{i}期", "url": f"https://example.com/{i}", "published_date": f"2026-09-0{i}"}
                  for i in (1, 2, 3, 4, 5, 5, 6)]
        issues.extend([{"title": "主页", "url": "https://example.com/"},
                       {"title": "bad", "url": "javascript:bad()"}, None])
        issues[6]["excerpt"] = "<script>bad()</script>"
        data = dataset(issues=issues, latest_post="[主页](https://example.com)")
        rendered = site.build_html(data, NOW)
        self.assertEqual(re.findall(r'class="article-link" href="https://example.com/(\d)"', rendered), list("65432"))
        self.assertIn("存档 · 5 页", rendered)
        self.assertIn("&lt;script&gt;bad()&lt;/script&gt;", rendered)
        self.assertNotIn("javascript:bad()", rendered)
        self.assertEqual(ET.fromstring(site.build_feed_xml(data, now=NOW)).findall("channel/item"), [])

    def test_legacy_metadata_only_provides_one_page_or_a_homepage(self):
        self.assertIn("1 页", site.build_html(dataset(), NOW))
        empty = site.build_html(dataset(latest_post=""), NOW)
        self.assertNotIn('class="book-pages"', empty)
        self.assertIn("暂无最新文章", empty)

    def test_missing_covers_do_not_repeat_in_any_three_visible_articles(self):
        data = dataset()
        data[0]["feeds"] = [
            dataset(name=f"周刊 {i}", latest_post=f"[文章 {i}](https://example.com/{i})")[0]["feeds"][0]
            for i in range(6)
        ]
        rendered = site.build_html(data, NOW)
        images = re.findall(r'class="featured-image" src="([^"]+)"', rendered)
        self.assertEqual(len(images), 6)
        self.assertEqual(images[0], "images/ai.webp")
        for image in images:
            self.assertTrue((site.ROOT / "template/site" / image).is_file(), image)
        for start in range(len(images) - 2):
            self.assertEqual(len(set(images[start:start + 3])), 3, images)

    def test_current_issue_uses_its_cached_cover_and_keeps_a_local_fallback(self):
        covers = {'https://example.com/post': {'path': 'covers/issue.jpg'}}
        rendered = site.build_html(dataset(), NOW, covers)
        self.assertIn('src="covers/issue.jpg" data-fallback="images/ai.webp"', rendered)
        newer = site.build_html(dataset(latest_post='[下一期](https://example.com/next)'), NOW, covers)
        self.assertNotIn('src="covers/issue.jpg"', newer)
        self.assertIn('src="images/ai.webp"', newer)

    def test_recent_filter_includes_seven_day_boundary_but_excludes_old_and_future_posts(self):
        for published, expected in [
            ("2026-10-15T00:00:00Z", True), ("2026-10-14T23:59:59Z", False),
            ("2026-10-22T00:00:01Z", False), ("bad-date", False),
        ]:
            with self.subTest(published=published):
                self.assertEqual(site.normalize(dataset(published_date=published), NOW)[0]["feeds"][0]["recent"], expected)

    def test_homepage_fallback_is_available_in_directory_but_is_not_published_as_an_article(self):
        data = dataset(latest_post="[主页](https://example.com)")
        rendered = site.build_html(data, NOW)
        self.assertIn("暂无最新文章", rendered)
        self.assertIn('href="https://example.com"', rendered)
        self.assertEqual(ET.fromstring(site.build_feed_xml(data, now=NOW)).findall("channel/item"), [])

    def test_rss_preserves_ampersands_and_parenthesized_urls_without_news_badge_markup(self):
        data = dataset(name="A & B", latest_post="[A & B](https://example.com/p_(1)?a=1&b=2)![news](https://example.com/new.png)")
        item = ET.fromstring(site.build_feed_xml(data, now=NOW)).find("channel/item")
        self.assertEqual(item.findtext("link"), "https://example.com/p_(1)?a=1&b=2")
        self.assertEqual(item.findtext("title"), "[AI] A & B - A & B")

    def test_untrusted_metadata_is_text_and_javascript_links_are_not_clickable(self):
        rendered = site.build_html(dataset(name='<script>alert("x")</script>', link="[主页](javascript:alert(1))", latest_post=""), NOW)
        self.assertIn("&lt;script&gt;", rendered)
        self.assertNotIn('<script>alert("x")', rendered)
        self.assertNotIn('href="javascript:', rendered)

    def test_rss_sorts_timezone_aware_naive_and_missing_dates_without_failing(self):
        data = dataset(published_date="2026-10-21T09:00:00+08:00")
        data[0]["feeds"] += [dataset(published_date="2026-10-21T02:00:00")[0]["feeds"][0], dataset(published_date="")[0]["feeds"][0]]
        items = ET.fromstring(site.build_feed_xml(data, "https://example.org/directory", NOW)).findall("channel/item")
        self.assertEqual(len(items), 3)
        self.assertIn("02:00:00", items[0].findtext("pubDate"))
        self.assertIn("01:00:00", items[1].findtext("pubDate"))
        self.assertIsNone(items[2].find("pubDate"))


if __name__ == "__main__":
    unittest.main()
