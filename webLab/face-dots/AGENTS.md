# face-dots
`photoToFace(photo, opts)` schneidet den Kopf per MediaPipe aus, `createFaceDots(canvas, opts)` macht daraus Federpunkte oder ASCII. Alles im Browser, nichts wird hochgeladen. Details und Beispiel: README.md.
Nur Quelltext, kein Build und kein Test hier; `@mediapipe/tasks-vision` muss die Seite selbst mitbringen (Peer). Modell und wasm lädt die Seite erst nach Einwilligung des Besuchers.
