<p align="center">
  <img src="docs/assets/google-news-catalyst-feed-banner.svg" alt="Google News Catalyst Feed dashboard preview" width="100%">
</p>

<h1 align="center">Google News Catalyst Feed</h1>

<p align="center">
  A polished local dashboard for turning Google News RSS searches into auditable trading catalyst review queues.
</p>

<p align="center">
  <img alt="Python 3.12+" src="https://img.shields.io/badge/Python-3.12%2B-3776AB?style=flat-square&logo=python&logoColor=white">
  <img alt="No dependencies" src="https://img.shields.io/badge/Runtime-stdlib_only-0B6FCE?style=flat-square">
  <img alt="Google News RSS" src="https://img.shields.io/badge/Source-Google_News_RSS-00A895?style=flat-square">
  <img alt="Trading boundary" src="https://img.shields.io/badge/Trade_Authority-none-C47A0A?style=flat-square">
</p>

Standalone local web app for searching Google News RSS and reviewing article
metadata from a 14-day window.

The app uses the Google News RSS pattern:

```text
https://news.google.com/rss/search?q=yourSearchTerms
```

It does not scrape arbitrary publisher pages. The local Python server fetches RSS
XML, parses item metadata, and resolves Google wrapper links on a best-effort
basis. If source resolution fails, the source button falls back to the Google
News URL.

## Run

From the repository root:

```powershell
pwsh.exe -NoProfile -ExecutionPolicy Bypass -File .\apps\google-news-catalyst-feed\start.ps1
```

Then open:

```text
http://127.0.0.1:8765
```

## Notes

- Google RSS `pubDate` is treated as discovery metadata, not execution-quality
  confirmation.
- Returned items are filtered locally to the selected 14-day window.
- Article descriptions come from RSS metadata only.
- The output is intended for catalyst discovery and watchlist review, not direct
  trade authorization.
