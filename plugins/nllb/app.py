# SPDX-License-Identifier: AGPL-3.0-or-later
# Copyright SL Revoy / Commons contributors
"""
NLLB translation sidecar.

Single-flight, lazy-load, idle-unload design:
  * model loads on first request (no startup cost when idle)
  * one request at a time through an asyncio.Lock (predictable VRAM)
  * background task unloads model + frees VRAM after IDLE_TTL_SEC of inactivity
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

logger = logging.getLogger("nllb-sidecar")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")

MODEL_NAME = os.environ.get("NLLB_MODEL", "facebook/nllb-200-distilled-600M")
IDLE_TTL_SEC = int(os.environ.get("NLLB_IDLE_TTL_SEC", "60"))
MAX_LENGTH = int(os.environ.get("NLLB_MAX_LENGTH", "512"))


class State:
    def __init__(self) -> None:
        self.lock = asyncio.Lock()
        self.tokenizer = None
        self.model = None
        self.last_used: float = 0.0
        self.in_flight: int = 0
        self.unload_task: Optional[asyncio.Task] = None
        self.device: Optional[str] = None


state = State()


def _load_model() -> None:
    """Lazy import + load. Called from inside the lock."""
    import torch  # type: ignore
    from transformers import AutoModelForSeq2SeqLM, AutoTokenizer  # type: ignore

    if state.model is not None:
        return

    device = "cuda" if torch.cuda.is_available() else "cpu"
    logger.info("loading %s on %s", MODEL_NAME, device)
    tokenizer = AutoTokenizer.from_pretrained(MODEL_NAME)
    model = AutoModelForSeq2SeqLM.from_pretrained(MODEL_NAME)
    model.to(device)
    model.eval()
    state.tokenizer = tokenizer
    state.model = model
    state.device = device
    logger.info("loaded %s", MODEL_NAME)


def _unload_model() -> None:
    if state.model is None:
        return
    logger.info("unloading %s (idle)", MODEL_NAME)
    state.model = None
    state.tokenizer = None
    try:
        import torch  # type: ignore
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass
    state.device = None


async def _idle_watcher() -> None:
    """Background task: unload model after IDLE_TTL_SEC with no activity."""
    try:
        while True:
            await asyncio.sleep(max(5, IDLE_TTL_SEC // 4))
            now = time.monotonic()
            if (
                state.model is not None
                and state.in_flight == 0
                and (now - state.last_used) >= IDLE_TTL_SEC
            ):
                async with state.lock:
                    if state.in_flight == 0 and (time.monotonic() - state.last_used) >= IDLE_TTL_SEC:
                        _unload_model()
    except asyncio.CancelledError:
        return


@asynccontextmanager
async def lifespan(app: FastAPI):
    state.unload_task = asyncio.create_task(_idle_watcher())
    try:
        yield
    finally:
        if state.unload_task:
            state.unload_task.cancel()
            try:
                await state.unload_task
            except Exception:
                pass


app = FastAPI(lifespan=lifespan)


class TranslateIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=20000)
    src: str = Field(..., pattern=r"^[a-z]{3}_[A-Za-z]{4}$")
    tgt: str = Field(..., pattern=r"^[a-z]{3}_[A-Za-z]{4}$")


class TranslateOut(BaseModel):
    text: str


@app.get("/healthz")
async def healthz() -> dict:
    now = time.monotonic()
    idle = max(0, int(now - state.last_used)) if state.last_used else None
    return {
        "status": "ok",
        "model": MODEL_NAME,
        "model_loaded": state.model is not None,
        "device": state.device,
        "idle_seconds": idle,
        "in_flight": state.in_flight,
    }


@app.post("/translate", response_model=TranslateOut)
async def translate(payload: TranslateIn) -> TranslateOut:
    state.in_flight += 1
    try:
        async with state.lock:
            if state.model is None:
                _load_model()

            tokenizer = state.tokenizer
            model = state.model
            tokenizer.src_lang = payload.src

            import torch  # type: ignore

            inputs = tokenizer(payload.text, return_tensors="pt", truncation=True).to(state.device)
            forced_bos = tokenizer.convert_tokens_to_ids(payload.tgt)
            with torch.no_grad():
                output_ids = model.generate(
                    **inputs,
                    forced_bos_token_id=forced_bos,
                    max_length=MAX_LENGTH,
                    num_beams=1,
                )
            text = tokenizer.batch_decode(output_ids, skip_special_tokens=True)[0]
            state.last_used = time.monotonic()
            return TranslateOut(text=text)
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("translate failed")
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        state.in_flight -= 1
