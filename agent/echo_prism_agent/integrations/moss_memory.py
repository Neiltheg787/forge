"""Official Moss-backed long-term memory for Forge.

Moss is the source of truth. Firestore is used only as an optional fallback/cache
when the Moss SDK or credentials are unavailable during local development.
"""

from __future__ import annotations

import json
import logging
import os
import re
import uuid
from datetime import datetime, timezone
from typing import Any

from google.cloud.firestore import SERVER_TIMESTAMP

logger = logging.getLogger(__name__)

SECRET_TERMS = ("secret", "token", "password", "credential", "api_key", "private key")


def _namespace(uid: str) -> str:
    safe_uid = re.sub(r"[^a-zA-Z0-9_-]+", "-", uid).strip("-")[:80] or "anonymous"
    prefix = (os.environ.get("MOSS_INDEX_PREFIX") or "forge-memory").strip() or "forge-memory"
    return f"{prefix}-{safe_uid}"


def _terms(text: str) -> list[str]:
    return [t.lower() for t in re.split(r"[\s/_:-]+", text) if len(t) > 2]


def _clean_payload(args: dict[str, Any]) -> dict[str, Any]:
    combined = json.dumps(args, default=str).lower()
    if any(term in combined for term in SECRET_TERMS):
        raise ValueError("Moss memory rejected because it appears to contain a secret or credential.")
    return {
        "title": (args.get("title") or "Engineering memory").strip()[:160],
        "summary": (args.get("summary") or "").strip()[:2000],
        "tags": [str(t).strip() for t in (args.get("tags") or []) if str(t).strip()][:12],
        "timestamp": (args.get("timestamp") or datetime.now(timezone.utc).isoformat()),
        "technologies": [str(t).strip() for t in (args.get("technologies") or []) if str(t).strip()][:12],
        "conversation": (args.get("conversation") or "").strip()[:4000],
        "resolution": (args.get("resolution") or "").strip()[:2000],
    }


def _memory_text(memory: dict[str, Any]) -> str:
    return "\n".join(
        [
            f"Title: {memory.get('title', '')}",
            f"Summary: {memory.get('summary', '')}",
            f"Tags: {', '.join(memory.get('tags') or [])}",
            f"Technologies: {', '.join(memory.get('technologies') or [])}",
            f"Conversation: {memory.get('conversation', '')}",
            f"Resolution: {memory.get('resolution', '')}",
            f"Timestamp: {memory.get('timestamp', '')}",
        ]
    )


def _doc_to_memory(doc: Any) -> dict[str, Any]:
    metadata = getattr(doc, "metadata", None) or {}
    score = float(getattr(doc, "score", 0.0) or 0.0)
    return {
        "id": getattr(doc, "id", metadata.get("id", "")),
        "title": metadata.get("title") or "Engineering memory",
        "summary": metadata.get("summary") or getattr(doc, "text", ""),
        "tags": metadata.get("tags") or [],
        "timestamp": metadata.get("timestamp") or "",
        "technologies": metadata.get("technologies") or [],
        "conversation": metadata.get("conversation") or "",
        "resolution": metadata.get("resolution") or "",
        "confidence": max(0.0, min(1.0, score)),
        "source": "moss",
    }


def _moss_credentials() -> tuple[str, str] | None:
    project_id = (os.environ.get("MOSS_PROJECT_ID") or "").strip()
    project_key = (os.environ.get("MOSS_PROJECT_KEY") or os.environ.get("MOSS_API_KEY") or "").strip()
    if not project_id or not project_key:
        return None
    return project_id, project_key


async def _moss_session(uid: str):
    credentials = _moss_credentials()
    if not credentials:
        raise RuntimeError("MOSS_PROJECT_ID and MOSS_API_KEY/MOSS_PROJECT_KEY are required")
    try:
        from moss import MossClient
    except ImportError as exc:
        raise RuntimeError("Install the official Moss SDK with `pip install moss`") from exc

    client = MossClient(credentials[0], credentials[1])
    return await client.session(index_name=_namespace(uid))


async def search_memory(uid: str, db, query: str, tags: list[str] | None = None, top_k: int = 5) -> dict[str, Any]:
    try:
        from moss import QueryOptions

        session = await _moss_session(uid)
        if tags:
            query_options = QueryOptions(
                top_k=top_k,
                alpha=0.75,
                filter={"field": "tags", "condition": {"$in": tags}},
            )
        else:
            query_options = QueryOptions(top_k=top_k, alpha=0.75)
        results = await session.query(query, query_options)
        docs = [_doc_to_memory(doc) for doc in getattr(results, "docs", [])]
        return {"ok": True, "source": "moss", "namespace": _namespace(uid), "results": docs}
    except Exception as exc:
        logger.warning("Moss semantic search unavailable, using Firestore fallback: %s", exc)
        return await _search_firestore_cache(uid, db, query, tags, top_k, str(exc))


async def store_memory(uid: str, db, args: dict[str, Any]) -> dict[str, Any]:
    payload = _clean_payload(args)
    memory_id = (args.get("memory_id") or str(uuid.uuid4())).strip()
    try:
        from moss import DocumentInfo

        session = await _moss_session(uid)
        await session.add_docs([
            DocumentInfo(id=memory_id, text=_memory_text(payload), metadata={**payload, "id": memory_id})
        ])
        await session.push_index()
        await _cache_firestore_memory(uid, db, memory_id, payload, source="moss")
        return {"ok": True, "source": "moss", "namespace": _namespace(uid), "memory_id": memory_id, **payload}
    except Exception as exc:
        logger.warning("Moss store unavailable, using Firestore fallback: %s", exc)
        return await _store_firestore_cache(uid, db, memory_id, payload, str(exc))


async def update_memory(uid: str, db, args: dict[str, Any]) -> dict[str, Any]:
    memory_id = (args.get("memory_id") or "").strip()
    if not memory_id:
        return {"ok": False, "error": "memory_id is required"}
    existing = await _get_existing_memory(uid, db, memory_id)
    _clean_payload(args)
    patch = {
        key: value
        for key, value in args.items()
        if key in {"title", "summary", "tags", "technologies", "conversation", "resolution"}
        and (value or key in {"tags", "technologies"})
    }
    merged = {**existing, **patch}
    merged["timestamp"] = existing.get("timestamp") or datetime.now(timezone.utc).isoformat()
    return await store_memory(uid, db, {"memory_id": memory_id, **merged})


async def auto_store_memory(uid: str, db, user_text: str, assistant_text: str) -> None:
    lowered = user_text.lower()
    if not any(term in lowered for term in ("remember", "architecture", "decision", "incident", "bug", "fix", "preference")):
        return
    await store_memory(uid, db, {
        "title": user_text[:120] or "Forge conversation",
        "summary": assistant_text[:1000],
        "tags": ["forge", "conversation"],
        "technologies": [],
        "conversation": user_text,
        "resolution": assistant_text[:1000],
    })


async def _get_existing_memory(uid: str, db, memory_id: str) -> dict[str, Any]:
    try:
        session = await _moss_session(uid)
        docs = await session.get_docs()
        for doc in docs:
            if getattr(doc, "id", "") == memory_id:
                return _doc_to_memory(doc)
    except Exception:
        pass
    try:
        snap = db.collection("users").document(uid).collection("moss_memory_cache").document(memory_id).get()
        return snap.to_dict() or {}
    except Exception:
        return {}


async def _cache_firestore_memory(uid: str, db, memory_id: str, payload: dict[str, Any], source: str) -> None:
    try:
        db.collection("users").document(uid).collection("moss_memory_cache").document(memory_id).set({
            **payload,
            "source": source,
            "updatedAt": SERVER_TIMESTAMP,
        })
    except Exception as exc:
        logger.debug("Skipping Firestore Moss cache: %s", exc)


async def _store_firestore_cache(uid: str, db, memory_id: str, payload: dict[str, Any], error: str) -> dict[str, Any]:
    ref = db.collection("users").document(uid).collection("moss_memory_cache").document(memory_id)
    ref.set({**payload, "source": "firestore-fallback", "moss_error": error, "createdAt": SERVER_TIMESTAMP, "updatedAt": SERVER_TIMESTAMP})
    return {"ok": True, "source": "firestore-fallback", "moss_error": error, "memory_id": memory_id, **payload}


async def _search_firestore_cache(
    uid: str,
    db,
    query: str,
    tags: list[str] | None,
    top_k: int,
    error: str,
) -> dict[str, Any]:
    docs = (
        db.collection("users")
        .document(uid)
        .collection("moss_memory_cache")
        .order_by("timestamp", direction="DESCENDING")
        .limit(100)
        .stream()
    )
    terms = set(_terms(query) + [t.lower() for t in (tags or [])])
    results = []
    for doc in docs:
        data = doc.to_dict() or {}
        haystack = _memory_text(data).lower()
        score = sum(1 for term in terms if term in haystack)
        if score > 0:
            results.append({"id": doc.id, **data, "confidence": min(0.8, 0.35 + score * 0.08), "source": "firestore-fallback"})
    return {"ok": True, "source": "firestore-fallback", "moss_error": error, "results": results[:top_k]}
