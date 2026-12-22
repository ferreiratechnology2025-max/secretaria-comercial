"""Persistent local Faster Whisper worker for the TypeScript STT port.

The worker is deliberately local-files-only: enabling STT in the panel never
downloads a model. A previously authorized CTranslate2 model must exist in the
configured model cache.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import tempfile
import time
from pathlib import Path

from faster_whisper import WhisperModel


def extension_for_mime(mime_type: str) -> str:
    value = (mime_type or "").lower().split(";", 1)[0].strip()
    return {
        "audio/ogg": ".ogg",
        "audio/opus": ".opus",
        "audio/mpeg": ".mp3",
        "audio/mp3": ".mp3",
        "audio/wav": ".wav",
        "audio/x-wav": ".wav",
        "audio/mp4": ".m4a",
        "audio/aac": ".aac",
    }.get(value, ".audio")


def error_code(error: Exception) -> str:
    message = str(error).lower()
    if "no such file" in message or "not found" in message or "local_files_only" in message:
        return "stt_model_unavailable"
    if "ffmpeg" in message or "decode" in message or "format" in message:
        return "stt_audio_decode_failed"
    return "stt_transcription_failed"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default="base")
    parser.add_argument("--model-root", required=True)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--compute-type", default="int8")
    args = parser.parse_args()

    model: WhisperModel | None = None
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        request_id = -1
        try:
            request = json.loads(line)
            request_id = int(request["id"])
            if model is None:
                model = WhisperModel(
                    args.model,
                    device=args.device,
                    compute_type=args.compute_type,
                    download_root=str(Path(args.model_root)),
                    local_files_only=True,
                    cpu_threads=0,
                    num_workers=1,
                )
            audio = base64.b64decode(str(request.get("audioBase64", "")), validate=True)
            if not audio:
                raise ValueError("audio_empty")
            suffix = extension_for_mime(str(request.get("mimeType", "")))
            temp_path: str | None = None
            try:
                with tempfile.NamedTemporaryFile(prefix="secretaria-stt-", suffix=suffix, delete=False) as temp:
                    temp.write(audio)
                    temp_path = temp.name
                started = time.perf_counter()
                language = str(request.get("language") or "").strip().lower()
                if language in {"pt-br", "pt_br", "ptbr"}:
                    language = "pt"
                segments, info = model.transcribe(
                    temp_path,
                    language=language or None,
                    task="transcribe",
                    beam_size=5,
                    condition_on_previous_text=False,
                    initial_prompt=request.get("prompt") or None,
                    vad_filter=True,
                    vad_parameters={"min_silence_duration_ms": 500},
                )
                text = " ".join(segment.text.strip() for segment in segments if segment.text.strip()).strip()
                elapsed_ms = round((time.perf_counter() - started) * 1000)
                response = {
                    "id": request_id,
                    "ok": True,
                    "text": text,
                    "language": getattr(info, "language", None),
                    "confidence": getattr(info, "language_probability", None),
                    "durationMs": elapsed_ms,
                }
            finally:
                if temp_path:
                    try:
                        os.unlink(temp_path)
                    except FileNotFoundError:
                        pass
        except Exception as error:  # noqa: BLE001 - worker boundary must return a safe code
            response = {"id": request_id, "ok": False, "error": error_code(error)}
        sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
