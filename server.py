#!/usr/bin/env python3
"""Local Google News RSS proxy for the catalyst feed web app."""

from __future__ import annotations

import argparse
import base64
import concurrent.futures
import email.utils
import html
import json
import re
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, time as dt_time, timedelta, timezone
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from zoneinfo import ZoneInfo


APP_ROOT = Path(__file__).resolve().parent
STATIC_ROOT = APP_ROOT / "static"
PACIFIC = ZoneInfo("America/Los_Angeles")
GOOGLE_RSS_BASE = "https://news.google.com/rss/search"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/126.0 Safari/537.36"
)
MAX_ITEMS = 120
REQUEST_TIMEOUT_SECONDS = 12
RESOLVE_TIMEOUT_SECONDS = 5
MAX_RESOLVE_WORKERS = 8

TICKER_STOP_WORDS = {
    "A",
    "AI",
    "CEO",
    "CFO",
    "COO",
    "ETF",
    "ETFs",
    "FDA",
    "IPO",
    "M&A",
    "Q1",
    "Q2",
    "Q3",
    "Q4",
    "SEC",
    "USA",
    "US",
    "USD",
}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the Google News Catalyst Feed app.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8765, type=int)
    return parser.parse_args()


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def parse_local_date(value: str | None, default: datetime) -> datetime:
    if not value:
        return default
    parsed = datetime.strptime(value, "%Y-%m-%d").replace(tzinfo=PACIFIC)
    return parsed


def parse_rfc2822(value: str) -> datetime | None:
    try:
        parsed = email.utils.parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def strip_html(value: str | None) -> str:
    if not value:
        return ""
    without_tags = re.sub(r"<[^>]+>", " ", value)
    collapsed = re.sub(r"\s+", " ", without_tags)
    return html.unescape(collapsed).strip()


def clean_title(title: str, source_name: str) -> str:
    value = html.unescape(title or "").strip()
    if source_name:
        suffix = f" - {source_name}"
        if value.endswith(suffix):
            value = value[: -len(suffix)].strip()
    return value


def extract_tickers(text: str) -> list[str]:
    found: set[str] = set()
    for match in re.findall(r"\(([A-Z][A-Z0-9.]{0,5})\)", text):
        if match not in TICKER_STOP_WORDS:
            found.add(match)
    for match in re.findall(r"\b[A-Z]{2,5}\b", text):
        if match not in TICKER_STOP_WORDS and not match.endswith("S"):
            found.add(match)
    return sorted(found)


def build_google_rss_url(query: str) -> str:
    params = {
        "q": query,
        "hl": "en-US",
        "gl": "US",
        "ceid": "US:en",
    }
    return f"{GOOGLE_RSS_BASE}?{urllib.parse.urlencode(params)}"


def fetch_url(url: str, timeout: int = REQUEST_TIMEOUT_SECONDS) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def extract_google_article_id(url: str) -> str:
    parsed = urllib.parse.urlparse(url)
    parts = [part for part in parsed.path.split("/") if part]
    if "articles" not in parts:
        return ""
    index = parts.index("articles")
    if index + 1 >= len(parts):
        return ""
    return parts[index + 1]


def decode_embedded_url_from_id(article_id: str) -> str:
    try:
        padding = "=" * ((4 - len(article_id) % 4) % 4)
        decoded = base64.urlsafe_b64decode(article_id + padding)
    except (ValueError, TypeError):
        return ""

    match = re.search(rb"https?://[^\x00-\x1f\s\"<>]+", decoded)
    if not match:
        return ""
    return match.group(0).decode("utf-8", errors="ignore")


def decode_google_article_url(article_id: str) -> str:
    if not article_id:
        return ""

    embedded = decode_embedded_url_from_id(article_id)
    if embedded:
        return embedded

    payload = (
        '[[["Fbv4je","[\\"garturlreq\\",[[\\"en-US\\",\\"US\\",'
        '[\\"FINANCE_TOP_INDICES\\",\\"WEB_TEST_1_0_0\\"],null,null,1,1,'
        '\\"US:en\\",null,180,null,null,null,null,null,0,null,null,'
        '[1608992183,723341000]],\\"en-US\\",\\"US\\",1,[2,3,4,8],'
        '1,0,\\"655000234\\",0,0,null,0],\\"'
        + article_id
        + '\\"]",null,"generic"]]]'
    )
    body = urllib.parse.urlencode({"f.req": payload}).encode("utf-8")
    request = urllib.request.Request(
        "https://news.google.com/_/DotsSplashUi/data/batchexecute?rpcids=Fbv4je",
        data=body,
        headers={
            "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
            "Referer": "https://news.google.com/",
            "User-Agent": USER_AGENT,
        },
        method="POST",
    )

    try:
        with urllib.request.urlopen(request, timeout=RESOLVE_TIMEOUT_SECONDS) as response:
            text = response.read().decode("utf-8", errors="replace")
    except (urllib.error.URLError, TimeoutError, socket.timeout, ValueError):
        return ""

    header = r'[\"garturlres\",\"'
    start_index = text.find(header)
    if start_index == -1:
        return ""
    start_index += len(header)
    end_index = text.find(r'\",', start_index)
    if end_index == -1:
        return ""

    url = text[start_index:end_index]
    return bytes(url, "utf-8").decode("unicode_escape")


def resolve_google_link(url: str) -> tuple[str, str]:
    """Return (best_url, status). Does not scrape the destination page."""
    if not url:
        return "", "missing"

    article_id = extract_google_article_id(url)
    decoded_url = decode_google_article_url(article_id)
    if decoded_url:
        return decoded_url, "decoded_source"

    try:
        request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(request, timeout=RESOLVE_TIMEOUT_SECONDS) as response:
            final_url = response.geturl()
    except (urllib.error.URLError, TimeoutError, socket.timeout, ValueError):
        return url, "google_fallback"

    parsed = urllib.parse.urlparse(final_url)
    if parsed.netloc.endswith("news.google.com"):
        return url, "google_fallback"
    return final_url, "resolved"


def parse_feed(xml_bytes: bytes, query: str, start_pt: datetime, end_pt: datetime) -> list[dict]:
    root = ET.fromstring(xml_bytes)
    channel = root.find("channel")
    items = [] if channel is None else channel.findall("item")
    results: list[dict] = []

    for item in items[:MAX_ITEMS]:
        raw_title = item.findtext("title", default="")
        google_link = item.findtext("link", default="")
        guid = item.findtext("guid", default="")
        raw_pub_date = item.findtext("pubDate", default="")
        raw_description = item.findtext("description", default="")
        source_el = item.find("source")
        source_name = source_el.text.strip() if source_el is not None and source_el.text else ""
        source_url = source_el.attrib.get("url", "") if source_el is not None else ""

        published_utc = parse_rfc2822(raw_pub_date)
        if published_utc is None:
            continue

        published_pt = published_utc.astimezone(PACIFIC)
        if not (start_pt <= published_pt <= end_pt):
            continue

        title = clean_title(raw_title, source_name)
        description = strip_html(raw_description)
        tickers = extract_tickers(f"{title} {description}")
        results.append(
            {
                "id": guid or google_link,
                "query": query,
                "title": title,
                "description": description,
                "source": source_name or urllib.parse.urlparse(source_url).netloc,
                "sourceUrl": source_url,
                "googleUrl": google_link,
                "sourceArticleUrl": google_link,
                "sourceResolution": "pending",
                "publishedAtUtc": published_utc.isoformat(),
                "publishedAtPt": published_pt.isoformat(),
                "publishedDatePt": published_pt.date().isoformat(),
                "publishedDisplay": published_pt.strftime("%b %-d, %Y %-I:%M %p PT")
                if sys.platform != "win32"
                else published_pt.strftime("%b %#d, %Y %#I:%M %p PT"),
                "tickers": tickers,
                "tradeAuthority": False,
            }
        )

    with concurrent.futures.ThreadPoolExecutor(max_workers=MAX_RESOLVE_WORKERS) as executor:
        future_to_index = {
            executor.submit(resolve_google_link, article["googleUrl"]): index
            for index, article in enumerate(results)
        }
        for future in concurrent.futures.as_completed(future_to_index):
            index = future_to_index[future]
            try:
                source_article_url, resolve_status = future.result()
            except Exception:
                source_article_url, resolve_status = results[index]["googleUrl"], "google_fallback"
            results[index]["sourceArticleUrl"] = source_article_url or results[index]["googleUrl"]
            results[index]["sourceResolution"] = resolve_status

    results.sort(key=lambda row: row["publishedAtUtc"], reverse=True)
    return results


class AppHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC_ROOT), **kwargs)

    def log_message(self, fmt: str, *args) -> None:
        timestamp = datetime.now(PACIFIC).strftime("%Y-%m-%d %H:%M:%S PT")
        print(f"[{timestamp}] {fmt % args}")

    def send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, indent=2).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/search":
            self.handle_search(parsed)
            return
        if parsed.path == "/health":
            self.send_json(200, {"ok": True, "now": utc_now().isoformat()})
            return
        super().do_GET()

    def handle_search(self, parsed: urllib.parse.ParseResult) -> None:
        query_params = urllib.parse.parse_qs(parsed.query)
        query = query_params.get("q", [""])[0].strip()
        if not query:
            self.send_json(400, {"error": "Search terms are required."})
            return

        now_pt = datetime.now(PACIFIC)
        default_end = datetime.combine(now_pt.date(), dt_time.max, tzinfo=PACIFIC)
        end_pt = parse_local_date(query_params.get("end", [None])[0], default_end)
        end_pt = datetime.combine(end_pt.date(), dt_time.max, tzinfo=PACIFIC)

        start_param = query_params.get("start", [None])[0]
        if start_param:
            start_pt = parse_local_date(start_param, end_pt)
        else:
            start_pt = end_pt - timedelta(days=13)
        start_pt = datetime.combine(start_pt.date(), dt_time.min, tzinfo=PACIFIC)

        google_url = build_google_rss_url(query)
        started = time.monotonic()

        try:
            xml_bytes = fetch_url(google_url)
            articles = parse_feed(xml_bytes, query, start_pt, end_pt)
        except ET.ParseError as exc:
            self.send_json(502, {"error": f"Google RSS returned invalid XML: {exc}"})
            return
        except (urllib.error.URLError, TimeoutError, socket.timeout) as exc:
            self.send_json(502, {"error": f"Google RSS request failed: {exc}"})
            return

        counts: dict[str, int] = {}
        for article in articles:
            counts[article["publishedDatePt"]] = counts.get(article["publishedDatePt"], 0) + 1

        elapsed_ms = round((time.monotonic() - started) * 1000)
        self.send_json(
            200,
            {
                "query": query,
                "googleRssUrl": google_url,
                "window": {
                    "startDatePt": start_pt.date().isoformat(),
                    "endDatePt": end_pt.date().isoformat(),
                    "timezone": "America/Los_Angeles",
                },
                "countsByDate": counts,
                "articles": articles,
                "meta": {
                    "count": len(articles),
                    "elapsedMs": elapsed_ms,
                    "source": "Google News RSS",
                    "tradeAuthority": False,
                },
            },
        )


def main() -> int:
    args = parse_args()
    server = ThreadingHTTPServer((args.host, args.port), AppHandler)
    print(f"Google News Catalyst Feed running at http://{args.host}:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
