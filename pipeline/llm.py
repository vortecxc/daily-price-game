"""Gemini access: one-off JSON answers and a tool-calling loop, with usage totals."""
import base64
import os
import random
import threading
import time
from collections import Counter
from io import BytesIO
from pathlib import Path

from dotenv import load_dotenv
from google import genai
from google.genai import types

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

# Free-tier models, best allowance first. Each has its own daily quota, so when one is spent the next takes over.
FREE_MODELS = ("gemini-3.5-flash-lite", "gemini-3.1-flash-lite")
_SPENT = set()
USAGE = Counter()
_LOCK = threading.Lock()
_CLIENT = None


class FatalError(RuntimeError):
    """A problem that affects every item (bad key, no credit), so the run should stop."""


class QuotaSpent(RuntimeError):
    """The current model has no requests left today."""


def models() -> list[str]:
    chosen = os.getenv("GEMINI_MODEL", "").strip()
    return [chosen] if chosen else list(FREE_MODELS)


def _with_fallback(work):
    """Run `work(model)`, starting over on the next model if one runs out of daily quota."""
    for name in models():
        if name not in _SPENT:
            try:
                return work(name)
            except QuotaSpent as e:
                with _LOCK:
                    if name not in _SPENT:
                        _SPENT.add(name)
                        print(f"quota    {name} is used up for today: {str(e)[:200]}", flush=True)
    raise FatalError("The free Gemini quota is used up for today. It resets at midnight Pacific time.")


def count(key: str, n: int = 1) -> None:
    with _LOCK:
        USAGE[key] += n


def _client():
    global _CLIENT
    with _LOCK:
        if _CLIENT is None:
            key = os.getenv("GEMINI_API_KEY", "").strip()
            if not key:
                raise FatalError("GEMINI_API_KEY is missing from .env (create one at https://aistudio.google.com/apikey)")
            # Retries happen in _create, where they are visible and can tell a spent quota from a busy moment.
            _CLIENT = genai.Client(
                api_key=key, http_options=types.HttpOptions(retry_options=types.HttpRetryOptions(attempts=0))
            )
            # The constructor turns 0 into 1, and that one retry sleeps for as long as Google asks (hours once the
            # daily quota is spent), so set it again before the interactions client reads it.
            _CLIENT._api_client._http_options.retry_options.attempts = 0
        return _CLIENT


def _retry_after(e) -> float | None:
    headers = getattr(e, "headers", None) or getattr(getattr(e, "response", None), "headers", None) or {}
    try:
        return float(headers.get("retry-after"))
    except (TypeError, ValueError):
        return None


def _create(model, **kwargs):
    client = _client()
    for attempt in range(6):
        try:
            r = client.interactions.create(model=model, timeout=90, **kwargs)
            break
        except Exception as e:
            code = getattr(e, "status_code", None) or getattr(e, "code", None)
            text, wait = str(e), _retry_after(e)
            if code in (401, 403) or "API key not valid" in text:
                raise FatalError(f"Gemini rejected the API key: {text[:300]}") from e
            if code == 429 and ("per day" in text or (wait or 0) > 90 or attempt == 5):
                raise QuotaSpent(text[:300]) from e
            transient = code == 429 or (isinstance(code, int) and code >= 500) or "Timeout" in type(e).__name__
            if not transient or attempt == 5:
                raise
            wait = min(60, wait or 4 * 2**attempt) + random.uniform(0, 3)
            print(f"waiting  Gemini is busy ({code or type(e).__name__}), retrying in {wait:.0f}s", flush=True)
            time.sleep(wait)
    u = r.usage
    if u:
        count("gemini_calls")
        count("input_tokens", u.total_input_tokens or 0)
        count("output_tokens", (u.total_output_tokens or 0) + (u.total_thought_tokens or 0))
    return r


def text_part(text: str) -> dict:
    return {"type": "text", "text": text}


def image_part(img, max_side: int = 768) -> dict:
    img = img.copy()
    img.thumbnail((max_side, max_side))
    if img.mode != "RGB":
        rgba = img.convert("RGBA")
        img = rgba.copy()
        flat = rgba.convert("RGB")
        flat.paste((255, 255, 255), (0, 0, *flat.size))
        flat.paste(rgba, mask=rgba.getchannel("A"))
        img = flat
    buf = BytesIO()
    img.save(buf, "JPEG", quality=88)
    return {"type": "image", "mime_type": "image/jpeg", "data": base64.b64encode(buf.getvalue()).decode()}


def ask_json(parts: list[dict], schema):
    """Ask one question and return a validated instance of the pydantic model `schema`."""
    fmt = {"type": "text", "mime_type": "application/json", "schema": schema.model_json_schema()}
    for attempt in range(2):
        r = _with_fallback(lambda m: _create(m, input=parts, response_format=fmt))
        try:
            return schema.model_validate_json(r.output_text or "")
        except ValueError:
            if attempt:
                raise


def run_agent(system: str, parts: list[dict], tools: list[dict], handle, max_turns: int = 18):
    return _with_fallback(lambda m: _agent_loop(m, system, parts, tools, handle, max_turns))


def _agent_loop(model, system, parts, tools, handle, max_turns):
    """Let Gemini call tools until `handle(name, args)` reports a final result.

    `handle` returns (parts, final). A `final` other than None ends the loop and is returned.
    Returns None if the turn limit is reached.
    """
    kwargs = {"system_instruction": system, "tools": tools}
    r = _create(model, input=parts, **kwargs)
    for turn in range(1, max_turns + 1):
        calls = [s for s in (r.steps or []) if s.type == "function_call"]
        left = max_turns - turn
        if not calls:
            reply = [text_part("Finish by calling submit_item or give_up.")]
        else:
            reply = []
            for c in calls:
                try:
                    result, final = handle(c.name, dict(c.arguments or {}))
                except (FatalError, QuotaSpent):
                    raise
                except Exception as e:
                    result, final = [text_part(f"Error: {type(e).__name__}: {str(e)[:300]}")], None
                if final is not None:
                    return final
                reply.append({"type": "function_result", "name": c.name, "call_id": c.id, "result": result})
            if left <= 4:
                reply[-1]["result"] = [*reply[-1]["result"], text_part(f"[{left} turns left: submit_item or give_up soon]")]
        if left == 0:
            return None
        r = _create(model, input=reply, previous_interaction_id=r.id, **kwargs)
    return None
