"""Voice biometric speaker verification and speech-to-text module."""

from __future__ import annotations

import json
import logging
import os
import subprocess
import tempfile
import wave
from pathlib import Path
from typing import Optional

import librosa
import numpy as np
import soundfile as sf
import speech_recognition as sr
from vosk import KaldiRecognizer, Model as VoskModel, SetLogLevel, SpkModel as VoskSpkModel

SetLogLevel(-1)

logger = logging.getLogger(__name__)

SAMPLE_RATE = 16000
MIN_AUDIO_SECONDS = 0.6
MIN_RMS_ENERGY = 0.003


def decode_audio_to_wav(raw_bytes: bytes, suffix: str = ".webm") -> Path:
    """Convert uploaded browser audio (webm/m4a/ogg) to 16 kHz mono WAV via ffmpeg."""
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as src_file:
        src_file.write(raw_bytes)
        src_path = Path(src_file.name)

    wav_path = src_path.with_suffix(".wav")
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(src_path),
        "-ac",
        "1",
        "-ar",
        str(SAMPLE_RATE),
        "-sample_fmt",
        "s16",
        str(wav_path),
    ]
    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
            timeout=30,
        )
    except subprocess.CalledProcessError as exc:
        src_path.unlink(missing_ok=True)
        wav_path.unlink(missing_ok=True)
        raise ValueError(
            f"Could not decode audio stream: {exc.stderr.decode(errors='ignore')[:200]}"
        ) from exc
    finally:
        src_path.unlink(missing_ok=True)

    return wav_path


def load_and_preprocess(wav_path: Path) -> np.ndarray:
    """Load WAV, trim leading/trailing silence, and validate speech energy."""
    audio, file_sr = sf.read(str(wav_path), dtype="float32")
    if audio.ndim > 1:
        audio = np.mean(audio, axis=1)
    if file_sr != SAMPLE_RATE:
        audio = librosa.resample(audio, orig_sr=file_sr, target_sr=SAMPLE_RATE)

    trimmed, _ = librosa.effects.trim(audio, top_db=28)
    duration = len(trimmed) / SAMPLE_RATE
    if duration < MIN_AUDIO_SECONDS:
        raise ValueError("Recording is too short or silent. Speak clearly for at least 1 second.")

    rms = float(np.sqrt(np.mean(trimmed**2)))
    if rms < MIN_RMS_ENERGY:
        raise ValueError("Audio volume is too low. Move closer to the microphone and retry.")

    # Peak normalize to [-1, 1]
    peak = float(np.max(np.abs(trimmed)))
    if peak > 0:
        trimmed = trimmed / peak
    return trimmed


class VoiceBiometricModel:
    """Extracts L2-normalized speaker embeddings via Vosk SpkModel (with librosa fallback) and computes cosine similarity."""

    def __init__(self) -> None:
        self._vosk_model: Optional[VoskModel] = None
        self._vosk_spk_model: Optional[VoskSpkModel] = None
        model_path = os.getenv("VOSK_MODEL_PATH", str(Path(__file__).parent / "models" / "vosk-model-small-en-us"))
        spk_path = os.getenv("VOSK_SPK_MODEL_PATH", str(Path(__file__).parent / "models" / "vosk-model-spk"))
        if Path(model_path).is_dir():
            try:
                self._vosk_model = VoskModel(model_path)
            except Exception as exc:
                logger.warning("Failed to load Vosk ASR model at %s: %s", model_path, exc)
        if Path(spk_path).is_dir():
            try:
                self._vosk_spk_model = VoskSpkModel(spk_path)
            except Exception as exc:
                logger.warning("Failed to load Vosk speaker model at %s: %s", spk_path, exc)

    def extract_embedding(self, audio: np.ndarray) -> np.ndarray:
        """Compute a discriminative, L2-normalized speaker embedding from 16 kHz mono audio."""
        if self._vosk_model is not None and self._vosk_spk_model is not None:
            pcm16 = (np.clip(audio, -1.0, 1.0) * 32767.0).astype(np.int16).tobytes()
            rec = KaldiRecognizer(self._vosk_model, SAMPLE_RATE)
            rec.SetSpkModel(self._vosk_spk_model)
            rec.AcceptWaveform(pcm16)
            res = json.loads(rec.FinalResult())
            spk_vec = res.get("spk")
            if spk_vec:
                emb = np.array(spk_vec, dtype=np.float32)
                norm = float(np.linalg.norm(emb))
                return emb / norm if norm > 0 else emb
        # Drop MFCC[0] (overall energy) so volume differences don't dominate
        mfcc = librosa.feature.mfcc(y=audio, sr=SAMPLE_RATE, n_mfcc=24)[1:]
        delta1 = librosa.feature.delta(mfcc)
        contrast = librosa.feature.spectral_contrast(y=audio, sr=SAMPLE_RATE)

        # Pitch contour on voiced frames (strong speaker-specific cue)
        f0 = librosa.yin(audio, fmin=50, fmax=400, sr=SAMPLE_RATE)
        voiced_f0 = f0[(f0 > 55) & (f0 < 395)]
        if len(voiced_f0) > 0:
            f0_stats = np.array(
                [
                    np.mean(voiced_f0),
                    np.median(voiced_f0),
                    np.std(voiced_f0),
                    np.percentile(voiced_f0, 25),
                    np.percentile(voiced_f0, 75),
                ],
                dtype=np.float32,
            ) / 150.0
        else:
            f0_stats = np.zeros(5, dtype=np.float32)

        stats = []
        for block in (mfcc, delta1, contrast):
            mean_vec = np.mean(block, axis=1)
            std_vec = np.std(block, axis=1)
            # Mean-center each block's mean vector to remove shared channel/speech bias
            mean_vec = mean_vec - np.mean(mean_vec)
            stats.append(mean_vec)
            stats.append(std_vec)

        # Weight pitch statistics so fundamental frequency differences strongly separate speakers
        stats.append(f0_stats * 4.0)

        embedding = np.concatenate(stats).astype(np.float32)
        norm = float(np.linalg.norm(embedding))
        if norm > 0:
            embedding = embedding / norm
        return embedding

    @staticmethod
    def cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
        """Return cosine similarity in [-1, 1] between two embeddings."""
        denom = float(np.linalg.norm(a) * np.linalg.norm(b))
        if denom == 0.0:
            return 0.0
        return float(np.dot(a, b) / denom)

    @staticmethod
    def merge_embeddings(a: np.ndarray, b: np.ndarray, weight_a: float = 0.5) -> np.ndarray:
        """Blend two speaker embeddings and re-normalize."""
        merged = weight_a * a + (1.0 - weight_a) * b
        norm = float(np.linalg.norm(merged))
        return merged / norm if norm > 0 else merged


def transcribe_wav(wav_path: Path) -> Optional[str]:
    """Transcribe speech from WAV using Vosk offline ASR (with SpeechRecognition fallback)."""
    model_path = os.getenv("VOSK_MODEL_PATH", str(Path(__file__).parent / "models" / "vosk-model-small-en-us"))
    if Path(model_path).is_dir():
        try:
            with wave.open(str(wav_path), "rb") as wf:
                rec = KaldiRecognizer(VoskModel(model_path), wf.getframerate())
                while True:
                    data = wf.readframes(4000)
                    if len(data) == 0:
                        break
                    rec.AcceptWaveform(data)
                text = json.loads(rec.FinalResult()).get("text", "")
                return text.strip().lower()
        except Exception as exc:
            logger.warning("Vosk transcription failed, falling back: %s", exc)

    recognizer = sr.Recognizer()
    try:
        with sr.AudioFile(str(wav_path)) as source:
            audio_data = recognizer.record(source)
        text = recognizer.recognize_google(audio_data, language="en-US")
        return text.strip().lower()
    except sr.UnknownValueError:
        return ""
    except Exception as exc:
        logger.warning("Speech transcription unavailable: %s", exc)
        return None


def phrase_matches(transcript: Optional[str], expected_phrase: str) -> bool:
    """Check whether the spoken transcript matches the expected challenge words."""
    if transcript is None:
        # Offline fallback: allow when speech-to-text service is unreachable
        return True
    if not transcript:
        return False

    spoken_words = set(transcript.lower().split())
    expected_words = [
        w.strip(".,!?;:\"'").lower()
        for w in expected_phrase.split()
        if w.strip(".,!?;:\"'")
    ]
    if not expected_words:
        return True
    matched = sum(1 for w in expected_words if w in spoken_words)
    return matched >= max(1, int(len(expected_words) * 0.6))
