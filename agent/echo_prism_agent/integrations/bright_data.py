"""Bright Data live research pipeline for Forge.

The SERP API finds candidate sources; Web Unlocker fetches the most relevant
pages so Forge can cite extracted page content instead of raw search snippets.
"""

from __future__ import annotations

import html
import logging
import os
import re
from html.parser import HTMLParser
from typing import Any
from urllib.parse import quote_plus, urlparse

import httpx

logger = logging.getLogger(__name__)

ENGINEERING_RESEARCH_TERMS = (
    "github issue",
    "issue",
    "release note",
    "changelog",
    "documentation",
    "docs",
    "cve",
    "security advisory",
    "vulnerability",
    "stackoverflow",
    "stack overflow",
    "status page",
    "incident report",
    "latest",
    "current",
    "today",
    "version",
    "vendor",
)


class MainTextParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self._skip_depth = 0
        self._title = ""
        self._in_title = False
        self._chunks: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in {"script", "style", "noscript", "svg"}:
            self._skip_depth += 1
        if tag == "title":
            self._in_title = True
        if tag in {"p", "li", "h1", "h2", "h3", "pre", "code", "article", "section"}:
            self._chunks.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag in {"script", "style", "noscript", "svg"} and self._skip_depth:
            self._skip_depth -= 1
        if tag == "title":
            self._in_title = False
        if tag in {"p", "li", "h1", "h2", "h3", "pre", "code"}:
            self._chunks.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth:
            return
        text = html.unescape(data).strip()
        if not text:
            return
        if self._in_title:
            self._title += f" {text}"
        else:
            self._chunks.append(f" {text}")

    @property
    def title(self) -> str:
        return re.sub(r"\s+", " ", self._title).strip()

    @property
    def text(self) -> str:
        text = re.sub(r"[ \t]+", " ", "".join(self._chunks))
        text = re.sub(r"\n{3,}", "\n\n", text)
        return text.strip()


def needs_external_research(text: str) -> bool:
    lowered = text.lower()
    return "http" in lowered or any(term in lowered for term in ENGINEERING_RESEARCH_TERMS)


def build_research_queries(query: str) -> list[tuple[str, str]]:
    lowered = query.lower()
    queries: list[tuple[str, str]] = []
    if "github" in lowered or "issue" in lowered:
        queries.append(("github_issues", f"{query} site:github.com inurl:/issues"))
    if "stack" in lowered or "error" in lowered or "exception" in lowered:
        queries.append(("stackoverflow", f"{query} site:stackoverflow.com/questions"))
    if "cve" in lowered or "vulnerab" in lowered or "security" in lowered:
        queries.append(("security", f"{query} site:nvd.nist.gov OR site:cve.org OR site:github.com/advisories"))
    if "release" in lowered or "version" in lowered or "changelog" in lowered:
        queries.append(("release_notes", f"{query} release notes changelog"))
    if "incident" in lowered or "outage" in lowered or "status" in lowered:
        queries.append(("incident", f"{query} public incident report status page"))
    if "doc" in lowered or "api" in lowered or "sdk" in lowered or "vendor" in lowered:
        queries.append(("documentation", f"{query} documentation docs API SDK"))
    queries.append(("general", query))
    deduped: list[tuple[str, str]] = []
    seen = set()
    for category, q in queries:
        if q not in seen:
            seen.add(q)
            deduped.append((category, q))
    return deduped[:4]


async def search_bright_data(query: str, top_k: int = 5) -> dict[str, Any]:
    api_key = (os.environ.get("BRIGHT_DATA_API_KEY") or os.environ.get("BRIGHTDATA_API_KEY") or "").strip()
    if not api_key:
        return {"ok": False, "error": "BRIGHT_DATA_API_KEY is not configured", "results": []}

    candidates: list[dict[str, Any]] = []
    async with httpx.AsyncClient(timeout=25) as http:
        for category, research_query in build_research_queries(query):
            candidates.extend(await _serp_search(http, api_key, research_query, category))

        selected = _dedupe_candidates(candidates)[: max(top_k, 3)]
        fetched = []
        for candidate in selected[:3]:
            page = await _fetch_page(http, api_key, candidate["url"])
            fetched.append(_summarize_candidate(query, candidate, page))

    remaining = [
        _summarize_candidate(query, candidate, {"title": candidate["title"], "text": candidate.get("summary", "")})
        for candidate in selected[3:top_k]
    ]
    results = [item for item in fetched + remaining if item.get("url")]
    return {"ok": True, "results": results[:top_k]}


async def _serp_search(http: httpx.AsyncClient, api_key: str, query: str, category: str) -> list[dict[str, Any]]:
    zone = (os.environ.get("BRIGHT_DATA_SERP_ZONE") or "serp_api1").strip()
    payload = {
        "zone": zone,
        "url": f"https://www.google.com/search?q={quote_plus(query)}&hl=en&gl=us",
        "format": "json",
    }
    try:
        resp = await http.post(
            "https://api.brightdata.com/request",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json=payload,
        )
        resp.raise_for_status()
        data = resp.json()
    except Exception as exc:
        logger.warning("Bright Data SERP failed for %s: %s", category, exc)
        return []

    candidates = []
    for rank, item in enumerate((data.get("organic") or [])[:5], start=1):
        url = item.get("link") or item.get("url") or ""
        if not url:
            continue
        candidates.append({
            "title": item.get("title") or item.get("source") or "Untitled source",
            "url": url,
            "summary": item.get("description") or item.get("snippet") or "",
            "source": item.get("source") or item.get("display_link") or urlparse(url).netloc,
            "category": category,
            "rank": rank,
        })
    return candidates


async def _fetch_page(http: httpx.AsyncClient, api_key: str, url: str) -> dict[str, str]:
    zone = (os.environ.get("BRIGHT_DATA_WEB_UNLOCKER_ZONE") or "web_unlocker1").strip()
    try:
        resp = await http.post(
            "https://api.brightdata.com/request",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={"zone": zone, "url": url, "format": "raw"},
        )
        resp.raise_for_status()
        raw = resp.text
    except Exception as exc:
        logger.warning("Bright Data page fetch failed for %s: %s", url, exc)
        return {"title": "", "text": ""}

    parser = MainTextParser()
    try:
        parser.feed(raw)
        return {"title": parser.title, "text": parser.text[:12000]}
    except Exception:
        text = re.sub(r"\s+", " ", raw)
        return {"title": "", "text": text[:12000]}


def _dedupe_candidates(candidates: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen = set()
    deduped = []
    for candidate in candidates:
        url = candidate["url"].split("#", 1)[0].rstrip("/")
        if url in seen:
            continue
        seen.add(url)
        candidate["url"] = url
        deduped.append(candidate)
    return sorted(deduped, key=lambda c: (c["rank"], 0 if c["category"] != "general" else 1))


def _summarize_candidate(query: str, candidate: dict[str, Any], page: dict[str, str]) -> dict[str, Any]:
    text = page.get("text") or candidate.get("summary") or ""
    summary = _extract_relevant_summary(query, text) or candidate.get("summary") or ""
    confidence = 0.78 if page.get("text") else 0.62
    if candidate.get("category") != "general":
        confidence += 0.07
    return {
        "title": page.get("title") or candidate.get("title") or "Untitled source",
        "url": candidate.get("url", ""),
        "summary": summary[:900],
        "source": candidate.get("source") or urlparse(candidate.get("url", "")).netloc,
        "category": candidate.get("category", "general"),
        "confidence": min(confidence, 0.92),
    }


def _extract_relevant_summary(query: str, text: str) -> str:
    terms = {t.lower() for t in re.split(r"[^a-zA-Z0-9_.+-]+", query) if len(t) > 2}
    sentences = re.split(r"(?<=[.!?])\s+|\n+", text)
    scored: list[tuple[int, str]] = []
    for sentence in sentences:
        clean = re.sub(r"\s+", " ", sentence).strip()
        if len(clean) < 40 or len(clean) > 500:
            continue
        score = sum(1 for term in terms if term in clean.lower())
        if score:
            scored.append((score, clean))
    if not scored:
        return re.sub(r"\s+", " ", text).strip()[:700]
    best = [sentence for _, sentence in sorted(scored, key=lambda item: item[0], reverse=True)[:3]]
    return " ".join(best)
