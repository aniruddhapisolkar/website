#!/usr/bin/env python3
"""Customize generated Leafpress pages and load page-specific styles.

Removes the generated top navigation bar and footer across the site, strips
automatic date labels, and injects homepage and cookbook assets. The RSS
feeds remain available. The four social profile icons live on the homepage's
first card.
"""
import re
from hashlib import sha256
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "_site"
NAV = re.compile(r'\s*<nav\b[^>]*\bclass="lp-nav"[^>]*>.*?</nav>', re.DOTALL)
THEME_TOGGLE = re.compile(r'<button\b(?=[^>]*\bclass="lp-theme-toggle")[^>]*>.*?</button>', re.DOTALL)
FOOTER = re.compile(r'\s*<footer\b[^>]*\bclass="lp-footer"[^>]*>.*?</footer>', re.DOTALL)
DATE_METADATA = re.compile(
    r'<span class="lp-date-info">.*?</span>|<time class="lp-index-date"[^>]*>.*?</time>',
    re.DOTALL,
)
HOME_STYLESHEET = "static/homepage.css"
HOME_SCRIPT = "static/homepage.js"
COOKBOOK_STYLESHEET = "static/cookbook.css"


def versioned_home_asset(asset):
    path = ROOT / asset
    if not path.is_file():
        raise RuntimeError(f"Missing homepage asset: {asset}.")
    version = sha256(path.read_bytes()).hexdigest()[:12]
    return f"{asset}?v={version}"


def guard_leafpress_nav_js():
    """Prevent Leafpress's bundled app.js from throwing when .lp-nav is removed."""
    start_marker = "      // Mobile reader tools use a disclosure with ordinary links and buttons."
    end_marker = "      // Copy buttons"
    patched = 0
    for script in (ROOT / "static" / "leafpress").glob("app.*.js"):
        source = script.read_text(encoding="utf-8")
        start = source.find(start_marker)
        end = source.find(end_marker)
        if start == -1 or end == -1 or end <= start:
            continue
        block = source[start:end]
        if "if (document.querySelector('.lp-nav'))" in block:
            continue
        wrapped = (
            "      if (document.querySelector('.lp-nav') && "
            "document.querySelector('.lp-nav-menu-toggle') && "
            "document.querySelector('.lp-nav-tools')) {\n"
            f"{block}"
            "      }\n\n"
        )
        script.write_text(source[:start] + wrapped + source[end:], encoding="utf-8")
        patched += 1
    if patched:
        print(f"Guarded missing .lp-nav handling in {patched} app script(s).")


def customize():
    navs_removed = 0
    dates_removed = 0
    for page in ROOT.rglob("*.html"):
        html = page.read_text(encoding="utf-8")
        updated, nav_count = NAV.subn("", html)
        updated, date_count = DATE_METADATA.subn("", updated)
        updated = THEME_TOGGLE.sub("", updated)
        updated = FOOTER.sub("", updated)
        relative = page.relative_to(ROOT)
        if page == ROOT / "index.html":
            updated = re.sub(r'<span class="lp-reading-time">.*?</span>', "", updated, flags=re.DOTALL)
            if "</head>" not in updated:
                raise RuntimeError("Expected a head element in the homepage.")
            stylesheet = versioned_home_asset(HOME_STYLESHEET)
            script = versioned_home_asset(HOME_SCRIPT)
            updated = updated.replace(
                "</head>",
                f'  <link rel="stylesheet" href="{stylesheet}">\n'
                f'  <script src="{script}" defer></script>\n'
                '</head>',
                1,
            )

        if relative.parts and relative.parts[0] == "cookbook":
            page_kind = "cookbook-index" if len(relative.parts) == 2 else "cookbook-article"
            updated, body_count = re.subn(
                r'<body class="lp-body">',
                f'<body class="lp-body cookbook-page {page_kind}">',
                updated,
                count=1,
            )
            if not body_count:
                raise RuntimeError(f"Expected a body element in {page}.")
            if not (ROOT / COOKBOOK_STYLESHEET).is_file():
                raise RuntimeError("Missing cookbook stylesheet.")
            updated = re.sub(r'<span class="lp-reading-time">.*?</span>', "", updated, flags=re.DOTALL)
            if "</head>" not in updated:
                raise RuntimeError(f"Expected a head element in {page}.")
            prefix = "../" * (len(relative.parts) - 1)
            updated = updated.replace(
                "</head>",
                f'  <link rel="stylesheet" href="{prefix}{COOKBOOK_STYLESHEET}">\n</head>',
                1,
            )
        if updated != html:
            page.write_text(updated, encoding="utf-8")
        navs_removed += nav_count
        dates_removed += date_count
    if not navs_removed:
        raise RuntimeError("No navigation bars were found to remove.")
    guard_leafpress_nav_js()
    print(f"Removed top navigation bar from {navs_removed} pages.")
    print(f"Removed {dates_removed} automatic date labels.")


if __name__ == "__main__":
    customize()
