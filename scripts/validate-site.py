#!/usr/bin/env python3
"""Check the published site structure, homepage profile icons, portfolio hierarchy and disabled graph."""
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit
import json

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "_site"
CONFIG = json.loads((ROOT / "leafpress.json").read_text(encoding="utf-8"))
BASE = urlsplit(CONFIG["site"]["baseURL"]).path.rstrip("/")

EXPECTED_SOCIALS = {
    "https://github.com/aniruddhapisolkar",
    "https://x.com/SmoothieBowl117",
    "https://www.chess.com/member/smoothiebowl117",
    "https://huggingface.co/aniruddhapisolkar",
}


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.links = []
        self.nav_links = []
        self.index_links = []
        self.social_links = []
        self.elements = set()
        self.feed(path.read_text(encoding="utf-8"))

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = set(attrs.get("class", "").split())
        self.elements.update(classes)
        if attrs.get("id"):
            self.elements.add(attrs["id"])
        if tag == "a" and attrs.get("href"):
            href = attrs["href"]
            self.links.append(href)
            if "lp-nav-link" in classes:
                self.nav_links.append(href)
            if "lp-index-link" in classes:
                self.index_links.append(href)
            if "arc-social-link" in classes:
                self.social_links.append(href)


def main():
    for path in SITE.rglob("*.html"):
        page = Page(path)
        if "lp-nav" in page.elements or page.nav_links:
            raise ValueError(f"Navigation bar still present on {path}")
        if {"lp-graph-toggle", "lp-graph-overlay", "lp-graph-panel"} & page.elements:
            raise ValueError(f"Graph UI still present on {path}")
        if "lp-footer" in page.elements:
            raise ValueError(f"Footer still present on {path}")

    home = Page(SITE / "index.html")
    if set(home.social_links) != EXPECTED_SOCIALS:
        raise ValueError(f"Unexpected homepage social links: {home.social_links}")

    if (SITE / "graph.json").exists() or list((SITE / "static").glob("graph-*")):
        raise ValueError("Graph artifacts are still published")

    portfolio = Page(SITE / "portfolio" / "index.html")
    for project in ("tsmt", "lle1"):
        href = f"{BASE}/portfolio/{project}/"
        if portfolio.index_links.count(href) != 1 or portfolio.links.count(href) != 1:
            raise ValueError(f"Expected exactly one native Portfolio entry: {href}")
        landing = Page(SITE / "portfolio" / project / "index.html")
        if landing.index_links:
            raise ValueError(f"Unexpected automatic child listing for {project}")

    experiment = Page(SITE / "portfolio" / "lle1" / "index.html")
    for slug in ("methodology", "daily-observations", "weekly-analyses",
                 "monthly-evaluations", "changes", "conclusions"):
        href = f"{BASE}/portfolio/lle1/{slug}/"
        if href not in experiment.links or not (SITE / "portfolio" / "lle1" / slug / "index.html").is_file():
            raise ValueError(f"Missing language learning experiment page: {href}")

    cookbook_index = SITE / "cookbook" / "index.html"
    cookbook = Page(cookbook_index)
    if cookbook_index.read_text(encoding="utf-8").count('class="cookbook-card"') != 12:
        raise ValueError("Expected twelve cookbook cards.")
    for slug in ("apple-pie", "triple-berry-cinnamon-rolls", "apple-turnovers",
                 "orange-cranberry-scones", "banana-bread", "blue-spirulina-latte",
                 "lavender-matcha-latte", "dragonfruit-mango-refresher",
                 "mille-feuille", "lemon-blueberry-cheesecake-bars", "tiramisu",
                 "gingerbread-waffles"):
        if cookbook.links.count(f"{slug}/") != 1:
            raise ValueError(f"Missing cookbook card link: {slug}")
        article = SITE / "cookbook" / slug / "index.html"
        if not article.is_file():
            raise ValueError(f"Missing cookbook article page: {slug}")
        if "cookbook-article-image" not in article.read_text(encoding="utf-8"):
            raise ValueError(f"Missing image in cookbook article: {slug}")
        if not (SITE / "static" / "images" / "cookbook" / f"{slug}.webp").is_file():
            raise ValueError(f"Missing cookbook image: {slug}")

    print("Validated portfolio entries, cookbook gallery, removed navbar, homepage social icons, and graph removal.")


if __name__ == "__main__":
    main()
