"""FastAPI backend for VoiceLock AI voice biometric authentication."""

from __future__ import annotations

import os
import random
import secrets
import time
from pathlib import Path
from typing import Any, Optional

import numpy as np
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from voice_model import (
    VoiceBiometricModel,
    decode_audio_to_wav,
    load_and_preprocess,
    phrase_matches,
    transcribe_wav,
)

LOGIN_THRESHOLD = 0.90
ENROLL_THRESHOLD = 0.88
CHALLENGE_TTL_SEC = 180
SESSION_TTL_SEC = 900
LOCKOUT_SEC = 60
MAX_FAILURES = 3

CHALLENGE_WORDS = [
    "amber", "beacon", "cedar", "delta", "echo", "falcon", "glacier", "harbor",
    "indigo", "jasper", "kestrel", "lantern", "meadow", "nebula", "olive", "prism",
    "quartz", "ripple", "sierra", "timber", "umbra", "velvet", "willow", "zenith",
]

app = FastAPI(title="VoiceLock AI Backend", version="1.0.0")

cors_origins = [
    o.strip()
    for o in os.getenv("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",")
    if o.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

model = VoiceBiometricModel()

# In-memory device store keyed by X-Device-Token
DEVICES: dict[str, dict[str, Any]] = {}
CHALLENGES: dict[str, dict[str, Any]] = {}
SESSIONS: dict[str, dict[str, Any]] = {}


def _get_device(device_token: Optional[str]) -> dict[str, Any]:
    if not device_token or len(device_token) != 64:
        raise HTTPException(status_code=400, detail="Missing or invalid X-Device-Token.")
    if device_token not in DEVICES:
        DEVICES[device_token] = {
            "phase": "voice",
            "embedding": None,
            "keyword": None,
            "failures": 0,
            "locked_until": 0.0,
            "history": [],
        }
    return DEVICES[device_token]


def _locked_for(device: dict[str, Any]) -> int:
    rem = int(max(0.0, device["locked_until"] - time.time()))
    return rem


def _require_session(authorization: Optional[str], device_token: Optional[str]) -> dict[str, Any]:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing session token.")
    token = authorization.removeprefix("Bearer ").strip()
    sess = SESSIONS.get(token)
    if not sess or sess["expires_at"] < time.time() or sess["device_token"] != device_token:
        SESSIONS.pop(token, None)
        raise HTTPException(status_code=401, detail="Session expired or invalid.")
    return sess


class ChallengeRequest(BaseModel):
    keyword: Optional[str] = None


@app.get("/api/status")
def get_status(x_device_token: Optional[str] = Header(default=None)):
    device = _get_device(x_device_token)
    return {"phase": device["phase"], "locked_for": _locked_for(device)}


@app.post("/api/challenge")
def create_challenge(
    body: ChallengeRequest,
    x_device_token: Optional[str] = Header(default=None),
):
    device = _get_device(x_device_token)
    locked = _locked_for(device)
    if locked > 0:
        raise HTTPException(status_code=429, detail=f"Locked for {locked}s after failed attempts.")

    purpose = device["phase"]
    words = " ".join(random.sample(CHALLENGE_WORDS, 3))

    if purpose == "voice":
        phrase = f"My voice is my key, {words}"
    elif purpose == "keyword":
        kw = (body.keyword or "").strip().lower()
        if not kw.isalpha() or not (3 <= len(kw) <= 24):
            raise HTTPException(status_code=400, detail="Keyword must be 3-24 English letters.")
        phrase = f"{kw} {words}"
        device["pending_keyword"] = kw
    elif purpose == "login":
        phrase = f"[your keyword] {words}"
    else:
        raise HTTPException(status_code=400, detail="Invalid device state.")

    challenge_id = secrets.token_urlsafe(24)
    CHALLENGES[challenge_id] = {
        "device_token": x_device_token,
        "purpose": purpose,
        "words": words,
        "phrase": phrase,
        "expected_spoken": (
            f"{device.get('keyword', '')} {words}".strip()
            if purpose == "login"
            else phrase
        ),
        "expires_at": time.time() + CHALLENGE_TTL_SEC,
    }
    return {
        "challenge_id": challenge_id,
        "purpose": purpose,
        "phrase": phrase,
        "words": words,
    }


@app.post("/api/verify")
async def verify_voice(
    challenge_id: str = Form(...),
    audio: UploadFile = File(...),
    x_device_token: Optional[str] = Header(default=None),
):
    t0 = time.perf_counter()
    device = _get_device(x_device_token)
    challenge = CHALLENGES.pop(challenge_id, None)
    if not challenge or challenge["device_token"] != x_device_token:
        raise HTTPException(status_code=400, detail="Invalid or expired challenge.")
    if challenge["expires_at"] < time.time():
        raise HTTPException(status_code=400, detail="Challenge expired. Request a new one.")

    raw_bytes = await audio.read()
    suffix = Path(audio.filename or "voice.webm").suffix or ".webm"
    wav_path: Optional[Path] = None
    steps: list[str] = []

    try:
        wav_path = decode_audio_to_wav(raw_bytes, suffix=suffix)
        steps.append("Decoded browser audio to 16 kHz mono WAV")
        samples = load_and_preprocess(wav_path)
        steps.append("Trimmed silence and normalized speech energy")
        probe_emb = model.extract_embedding(samples)
        steps.append("Extracted 250-dim MFCC + spectral + pitch speaker embedding")
        transcript = transcribe_wav(wav_path)
        steps.append(
            f"Speech recognition: '{transcript}'"
            if transcript is not None
            else "Speech recognition offline; using acoustic fallback"
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    finally:
        if wav_path is not None:
            wav_path.unlink(missing_ok=True)

    purpose = challenge["purpose"]
    phrase_ok = phrase_matches(transcript, challenge["expected_spoken"])
    similarity: Optional[float] = None
    threshold: Optional[float] = None
    allowed = False
    reason = ""
    action = ""
    session_token: Optional[str] = None

    if purpose == "voice":
        if not phrase_ok:
            reason = "Spoken phrase did not match the challenge."
        else:
            device["embedding"] = probe_emb.tolist()
            device["phase"] = "keyword"
            allowed = True
            action = "request_keyword"
            steps.append("Stored initial L2-normalized voice template")
    elif purpose == "keyword":
        enrolled = np.array(device["embedding"], dtype=np.float32)
        similarity = model.cosine_similarity(enrolled, probe_emb)
        threshold = ENROLL_THRESHOLD
        steps.append(f"Speaker cosine similarity: {similarity:.3f} (threshold {threshold:.2f})")
        if not phrase_ok:
            reason = "Spoken keyword and challenge words did not match."
        elif similarity < threshold:
            reason = "Voice did not match the enrolled speaker."
        else:
            merged = model.merge_embeddings(enrolled, probe_emb, weight_a=0.5)
            device["embedding"] = merged.tolist()
            device["keyword"] = device.pop("pending_keyword", "")
            device["phase"] = "login"
            device["failures"] = 0
            allowed = True
            action = "grant_access"
            session_token = secrets.token_urlsafe(32)
            SESSIONS[session_token] = {
                "device_token": x_device_token,
                "expires_at": time.time() + SESSION_TTL_SEC,
            }
            steps.append("Updated speaker template and issued session token")
    elif purpose == "login":
        enrolled = np.array(device["embedding"], dtype=np.float32)
        similarity = model.cosine_similarity(enrolled, probe_emb)
        threshold = LOGIN_THRESHOLD
        steps.append(f"Speaker cosine similarity: {similarity:.3f} (threshold {threshold:.2f})")
        if not phrase_ok:
            reason = "Spoken keyword or challenge words did not match."
        elif similarity < threshold:
            reason = "Voice similarity below verification threshold."
        else:
            device["failures"] = 0
            allowed = True
            action = "grant_access"
            session_token = secrets.token_urlsafe(32)
            SESSIONS[session_token] = {
                "device_token": x_device_token,
                "expires_at": time.time() + SESSION_TTL_SEC,
            }
            steps.append("Verified speaker identity and issued session token")

    if not allowed and purpose == "login":
        device["failures"] += 1
        if device["failures"] >= MAX_FAILURES:
            device["locked_until"] = time.time() + LOCKOUT_SEC
            device["failures"] = 0

    duration_ms = int((time.perf_counter() - t0) * 1000)
    device["history"].insert(
        0,
        {
            "created": int(time.time()),
            "purpose": purpose,
            "similarity": similarity,
            "phrase_match": phrase_ok,
            "allowed": allowed,
            "duration_ms": duration_ms,
        },
    )
    device["history"] = device["history"][:25]

    return {
        "allowed": allowed,
        "phase": device["phase"],
        "action": action,
        "similarity": similarity,
        "threshold": threshold,
        "reason": reason,
        "session_token": session_token,
        "locked_for": _locked_for(device),
        "steps": steps,
    }


@app.get("/api/dashboard")
def get_dashboard(
    authorization: Optional[str] = Header(default=None),
    x_device_token: Optional[str] = Header(default=None),
):
    sess = _require_session(authorization, x_device_token)
    device = _get_device(x_device_token)
    return {
        "expires_at": sess["expires_at"],
        "threshold": LOGIN_THRESHOLD,
        "history": device["history"],
        "content": {
            "overview": "Your voice biometric profile and spoken challenge were verified by the local Python ML pipeline.",
            "workflow": [
                {"title": "Audio capture", "description": "Browser MediaRecorder streams 16 kHz-compatible audio to FastAPI."},
                {"title": "Feature extraction", "description": "Librosa extracts MFCCs, deltas, spectral descriptors, and pitch."},
                {"title": "Cosine scoring", "description": "L2-normalized embeddings are compared against your enrolled template."},
                {"title": "Agent decision", "description": "Deterministic rules verify both speaker identity and spoken challenge."},
            ],
            "ml": [
                {"name": "Speaker Embedding", "tag": "MFCC + Pitch", "description": "250-dimensional L2-normalized acoustic voiceprint."},
                {"name": "Speech Recognition", "tag": "ASR", "description": "Verifies the secret keyword and randomized challenge words."},
            ],
            "agent": [
                "Decode and validate audio energy and duration.",
                "Extract speaker embedding and compute cosine similarity.",
                "Verify spoken keyword and challenge words.",
                "Issue time-limited session token or enforce lockout.",
            ],
            "stack": [
                ["React + Vite", "Frontend biometric UI"],
                ["FastAPI", "Python API server"],
                ["Librosa + NumPy", "Acoustic feature extraction"],
                ["FFmpeg", "Browser audio decoding"],
            ],
        },
    }


@app.post("/api/logout")
def logout(
    authorization: Optional[str] = Header(default=None),
    x_device_token: Optional[str] = Header(default=None),
):
    if authorization and authorization.startswith("Bearer "):
        token = authorization.removeprefix("Bearer ").strip()
        SESSIONS.pop(token, None)
    return {"ok": True}


@app.delete("/api/profile")
def delete_profile(x_device_token: Optional[str] = Header(default=None)):
    if x_device_token:
        DEVICES.pop(x_device_token, None)
        for tok in [k for k, v in SESSIONS.items() if v["device_token"] == x_device_token]:
            SESSIONS.pop(tok, None)
    return {"ok": True}
