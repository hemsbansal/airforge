# Airforge

Grab, throw and pull apart holograms with your bare hands, using a webcam. It is one offline HTML file, and the video never leaves your device.

**To use it:** open `index.html` in desktop Chrome or Edge and choose **Turn on camera**. On a phone the page has to be served over https.

| Move | With your hands | With a mouse |
|---|---|---|
| Grab | Pinch thumb and finger on an object | Hold the button |
| Throw | Let go while moving | Let go while moving |
| Pull apart | Pinch with both hands and spread | Scroll |
| Blast | Make a fist, wait, open your hand | Hold Space, let go |
| Draw | Point with one finger | Hold D |

## Development

`src/sim.js` has gestures and physics (no graphics), `src/tracker.js` the camera and hand tracking, `src/scene.js` the visuals.
Run `npm install`, then `npm run build` or `npm test`. The browser test also needs Playwright, ffmpeg, and MediaPipe's sample photos `hands.jpg` (woman_hands), `fist.jpg` and `pointing_up.jpg` in `tests/media/`.

Built with [three.js](https://threejs.org) (MIT) and [MediaPipe](https://ai.google.dev/edge/mediapipe) hand tracking (Apache 2.0).
