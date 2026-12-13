"""
Detección de caras con OpenCV (opencv-python-headless 4.x, clasificador Haar incluido en
cv2.data.haarcascades; OpenCV 5 ya no lo incluye).

Toma N fotogramas repartidos por el vídeo y devuelve, en una línea JSON, las caras de cada uno
en coordenadas normalizadas (0..1):
  {"type": "faces", "width": 1920, "height": 1080, "frames": [{"t": 1.5, "faces": [[x, y, w, h], ...]}]}
o {"type": "error", "code": "...", "detail": "..."}.

API usada (documentación de OpenCV): cv2.VideoCapture, CAP_PROP_FRAME_COUNT/FPS/POS_MSEC,
cv2.CascadeClassifier(...).detectMultiScale(gray, scaleFactor, minNeighbors, minSize).
"""

import argparse
import json
import os
import sys


def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--video")
    ap.add_argument("--samples", type=int, default=24)
    a = ap.parse_args()
    try:
        import cv2
    except Exception as e:  # noqa: BLE001
        emit({"type": "error", "code": "NOT_INSTALLED", "detail": str(e)})
        return 1
    cascade_path = os.path.join(cv2.data.haarcascades, "haarcascade_frontalface_default.xml")
    if a.check:
        emit({"type": "check", "opencv": cv2.__version__, "cascade": os.path.exists(cascade_path)})
        return 0
    if not os.path.exists(cascade_path):
        emit({"type": "error", "code": "NO_CASCADE", "detail": cascade_path})
        return 1
    cascade = cv2.CascadeClassifier(cascade_path)
    cap = cv2.VideoCapture(a.video)
    if not cap.isOpened():
        emit({"type": "error", "code": "OPEN_FAILED", "detail": "no se pudo abrir el vídeo"})
        return 1
    w = cap.get(cv2.CAP_PROP_FRAME_WIDTH)
    h = cap.get(cv2.CAP_PROP_FRAME_HEIGHT)
    fps = cap.get(cv2.CAP_PROP_FPS) or 30
    count = cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0
    dur = count / fps if count > 0 else 0
    n = max(1, min(120, a.samples))
    frames = []
    for i in range(n):
        t = dur * (i + 0.5) / n if dur > 0 else i
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000)
        ok, img = cap.read()
        if not ok or img is None:
            continue
        ih, iw = img.shape[:2]
        # Se trabaja a 640 px de ancho como mucho (más rápido; las caras de cámara siguen viéndose).
        k = min(1.0, 640.0 / iw)
        small = cv2.resize(img, (int(iw * k), int(ih * k))) if k < 1 else img
        gray = cv2.equalizeHist(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY))
        found = cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=5, minSize=(24, 24))
        sw, sh = small.shape[1], small.shape[0]
        faces = [[round(x / sw, 4), round(y / sh, 4), round(fw / sw, 4), round(fh / sh, 4)] for (x, y, fw, fh) in found]
        frames.append({"t": round(t, 2), "faces": faces})
        emit({"type": "progress", "done": i + 1, "total": n})
    emit({"type": "faces", "width": int(w), "height": int(h), "frames": frames})
    return 0


if __name__ == "__main__":
    sys.exit(main())
