"""
Transcripción local con faster-whisper (https://github.com/SYSTRAN/faster-whisper, v1.2.x).

La app lo lanza con el Python de su propio entorno, sin shell, y lee una línea JSON por evento
en stdout:
  {"type": "info", "device": "cpu", "compute": "int8", "model": "small"}
  {"type": "warning", "code": "CUDA_FALLBACK", "detail": "..."}
  {"type": "progress", "seconds": 12.3, "total": 30.0}
  {"type": "result", "language": "es", "words": [{"w": "hola", "s": 0.1, "e": 0.4, "p": 0.98}]}
  {"type": "error", "code": "...", "detail": "..."}

API usada (README de faster-whisper):
  WhisperModel(model_size, device=..., compute_type=..., download_root=...)
  model.transcribe(audio, word_timestamps=True, vad_filter=True, language=...)
  segment.words -> word.start, word.end, word.word, word.probability
"""

import argparse
import json
import sys


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def cuda_devices():
    try:
        import ctranslate2

        return ctranslate2.get_cuda_device_count()
    except Exception:  # noqa: BLE001 - cualquier fallo = sin CUDA
        return 0


def check():
    try:
        import ctranslate2
        import faster_whisper
    except Exception as e:  # noqa: BLE001
        emit({"type": "error", "code": "NOT_INSTALLED", "detail": str(e)})
        return 1
    emit(
        {
            "type": "check",
            "faster_whisper": faster_whisper.__version__,
            "ctranslate2": ctranslate2.__version__,
            "cuda_devices": cuda_devices(),
            "python": sys.version.split()[0],
        }
    )
    return 0


def load(model, models_dir, device, compute):
    from faster_whisper import WhisperModel

    return WhisperModel(model, device=device, compute_type=compute, download_root=models_dir)


def read_wav(path):
    """WAV PCM 16 bits mono 16 kHz (lo genera ffmpeg en la app) -> float32 en [-1, 1].

    Se pasa a faster-whisper como np.ndarray para no depender de PyAV: faster-whisper 1.2.1
    llama a av.open(..., metadata_errors=...), parámetro que ya no acepta PyAV 19.
    """
    import wave

    import numpy as np

    with wave.open(path, "rb") as w:
        if w.getsampwidth() != 2 or w.getnchannels() != 1 or w.getframerate() != 16000:
            raise ValueError("se esperaba WAV PCM 16 bits mono a 16 kHz")
        data = w.readframes(w.getnframes())
    return np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0


def run(model_obj, audio, language, total):
    segments, info = model_obj.transcribe(read_wav(audio), word_timestamps=True, vad_filter=True, language=language or None, beam_size=5)
    words = []
    for seg in segments:  # generador: la transcripción ocurre al iterar
        for w in seg.words or []:
            words.append({"w": w.word.strip(), "s": round(w.start, 3), "e": round(w.end, 3), "p": round(w.probability, 3)})
        emit({"type": "progress", "seconds": round(seg.end, 2), "total": total})
    return info.language, [w for w in words if w["w"]]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--audio")
    ap.add_argument("--model", default="small", choices=["tiny", "base", "small", "medium", "large-v3"])
    ap.add_argument("--models-dir")
    ap.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda"])
    ap.add_argument("--language", default="")
    ap.add_argument("--duration", type=float, default=0.0)
    a = ap.parse_args()
    if a.check:
        return check()
    if not a.audio or not a.models_dir:
        emit({"type": "error", "code": "BAD_ARGS", "detail": "faltan --audio o --models-dir"})
        return 2

    want_cuda = a.device == "cuda" or (a.device == "auto" and cuda_devices() > 0)
    attempts = [("cuda", "float16"), ("cpu", "int8")] if want_cuda else [("cpu", "int8")]
    last = None
    for i, (device, compute) in enumerate(attempts):
        try:
            emit({"type": "info", "device": device, "compute": compute, "model": a.model})
            m = load(a.model, a.models_dir, device, compute)
            lang, words = run(m, a.audio, a.language, a.duration)
            emit({"type": "result", "language": lang, "device": device, "words": words})
            return 0
        except Exception as e:  # noqa: BLE001
            last = e
            if device == "cuda" and i + 1 < len(attempts):
                # Faltan cuBLAS/cuDNN o la GPU no sirve: seguimos en CPU.
                emit({"type": "warning", "code": "CUDA_FALLBACK", "detail": str(e)[:500]})
                continue
    emit({"type": "error", "code": "TRANSCRIBE_FAILED", "detail": str(last)[:2000]})
    return 1


if __name__ == "__main__":
    sys.exit(main())
