// Person mask for tools/stylize.sh (MASK=…): runs MediaPipe's DeepLab v3
// segmenter in a headless browser, locally, once per photo. The model sees
// 257×257, so the photo goes through in overlapping squares and every pixel
// is a person if at least half the squares that saw it say so; small people
// (a kid in the air) still get enough pixels, single false hits drop out.
// Writes <out>: white = person, black = background.
//
// usage: node tools/cutout.mjs <photo> <out.png>
// needs: playwright (headless Chromium), the model in tools/.cache/ (downloaded once)
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir, access } from "node:fs/promises";
import { extname, resolve } from "node:path";

// require() so a globally installed playwright works too (NODE_PATH)
const { chromium } = createRequire(import.meta.url)("playwright");

const [, , photo, out] = process.argv;
if (!photo || !out) throw new Error("usage: node tools/cutout.mjs <photo> <out.png>");

const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/image_segmenter/deeplab_v3/float32/1/deeplab_v3.tflite";
const MODEL = resolve("tools/.cache/deeplab_v3.tflite");
// DeepLab (Pascal VOC) class: 15 person (default), 12 dog
const PERSON = Number(process.env.CLASS ?? 15);
const TILE = Number(process.env.TILE ?? 0.5); // square size as a share of the short side
await access(MODEL).catch(async () => {
  await mkdir(resolve("tools/.cache"), { recursive: true });
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`model download failed: ${res.status}`);
  await writeFile(MODEL, Buffer.from(await res.arrayBuffer()));
});

// the browser needs the files over http (wasm can't load from file://)
const files = {
  "/vision.mjs": "node_modules/@mediapipe/tasks-vision/vision_bundle.mjs",
  "/wasm/vision_wasm_internal.js": "node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.js",
  "/wasm/vision_wasm_internal.wasm": "node_modules/@mediapipe/tasks-vision/wasm/vision_wasm_internal.wasm",
  "/model.tflite": MODEL,
  "/photo": resolve(photo),
};
const types = { ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm" };
const server = createServer(async (req, res) => {
  if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>cutout</title>");
  const path = files[req.url ?? ""];
  if (!path) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream" });
  res.end(await readFile(path));
}).listen(0);
const base = `http://localhost:${server.address().port}`;

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto(base); // an empty page on the same origin as the files
const png = await page.evaluate(async ([person, TILE]) => {
  const { FilesetResolver, ImageSegmenter } = await import("/vision.mjs");
  const vision = await FilesetResolver.forVisionTasks("/wasm");
  const seg = await ImageSegmenter.createFromOptions(vision, {
    baseOptions: { modelAssetPath: "/model.tflite" },
    runningMode: "IMAGE",
    outputCategoryMask: true,
  });
  const img = new Image();
  img.src = "/photo";
  await img.decode();
  const W = img.naturalWidth, H = img.naturalHeight;
  // votes per pixel: how many squares saw a person there, out of how many saw it
  const votes = new Float32Array(W * H), seen = new Uint16Array(W * H);

  // overlapping squares, half a square apart, along both axes
  const size = Math.round(Math.min(W, H) * TILE); // smaller squares = finer mask
  const steps = (len) => {
    const n = Math.max(1, Math.ceil((len - size) / (size / 2)) + 1);
    return Array.from({ length: n }, (_, i) => (n === 1 ? 0 : Math.round(((len - size) * i) / (n - 1))));
  };
  const tile = document.createElement("canvas");
  tile.width = tile.height = size;
  const tctx = tile.getContext("2d", { willReadFrequently: true });
  const m = document.createElement("canvas");
  for (const y of steps(H)) for (const x of steps(W)) {
    tctx.drawImage(img, x, y, size, size, 0, 0, size, size);
    const mask = seg.segment(tile).categoryMask;
    const data = mask.getAsUint8Array();
    m.width = mask.width;
    m.height = mask.height;
    const mctx = m.getContext("2d");
    const px = mctx.createImageData(m.width, m.height);
    for (let i = 0; i < data.length; i++) {
      const v = data[i] === person ? 255 : 0;
      px.data.set([v, v, v, 255], i * 4);
    }
    mctx.putImageData(px, 0, 0);
    mask.close();
    // scale this square's mask up to its place and count the votes
    tctx.drawImage(m, 0, 0, size, size);
    const up = tctx.getImageData(0, 0, size, size).data;
    for (let ty = 0; ty < size; ty++) for (let tx = 0; tx < size; tx++) {
      const i = (y + ty) * W + (x + tx);
      votes[i] += up[(ty * size + tx) * 4] / 255;
      seen[i]++;
    }
  }
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d");
  const res = ctx.createImageData(W, H);
  for (let i = 0; i < W * H; i++) {
    const v = seen[i] && votes[i] / seen[i] >= 0.5 ? 255 : 0;
    res.data.set([v, v, v, 255], i * 4);
  }
  ctx.putImageData(res, 0, 0);
  return c.toDataURL("image/png");
}, [PERSON, TILE]);
await writeFile(out, Buffer.from(png.split(",")[1], "base64"));
await browser.close();
server.close();
console.log(`${photo} → ${out}`);
