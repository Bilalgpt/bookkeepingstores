// Draws the app icons (all rectangles, so no image library is needed). Run: node tools/icons.mjs
import { deflateSync, crc32 } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const RECTS = [[0, 0, 512, 512, '#9b1b27'], [0, 0, 104, 512, '#741019']];
for (let y = 20; y < 512; y += 96) RECTS.push([66, y, 14, 66, '#f6e9e4'], [0, y, 80, 14, '#f6e9e4']); // stitches
RECTS.push([152, 144, 256, 224, '#ffffff'], [322, 160, 7, 192, '#e2a3a8'], [178, 192, 116, 16, '#5b636e'], [178, 248, 116, 16, '#5b636e'], [178, 304, 116, 16, '#5b636e'],
  [350, 192, 36, 16, '#b01c2b'], [350, 248, 36, 16, '#b01c2b'], [350, 304, 36, 16, '#126a41']);

writeFileSync('public/icon.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${RECTS.map(([x, y, w, h, c]) => `<path fill="${c}" d="M${x} ${y}h${w}v${h}h-${w}z"/>`).join('')}</svg>\n`);

function png(size) {
  const k = 4, n = size * k, big = new Uint8Array(n * n * 3); // draw 4x larger, then average for smooth edges
  for (const [x, y, w, h, c] of RECTS) {
    const rgb = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)), at = (v) => Math.min(n, Math.round(v * n / 512));
    for (let j = at(y); j < at(y + h); j++) for (let i = at(x); i < at(x + w); i++) big.set(rgb, (j * n + i) * 3);
  }
  const raw = Buffer.alloc(size * (size * 3 + 1));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) for (let c = 0; c < 3; c++) {
    let sum = 0;
    for (let j = 0; j < k; j++) for (let i = 0; i < k; i++) sum += big[((y * k + j) * n + x * k + i) * 3 + c];
    raw[y * (size * 3 + 1) + 1 + x * 3 + c] = Math.round(sum / (k * k));
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), len = Buffer.alloc(4), crc = Buffer.alloc(4);
    len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
for (const size of [180, 192, 512]) writeFileSync(`public/icon-${size}.png`, png(size));

// Android icon layers: a 108-unit canvas of which phones show about the middle 72
const RES = 'android/app/src/main/res/', S = 72 / 512, r2 = (v) => Math.round(v * 100) / 100;
const vector = (rects, size = 108) => `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="${size}dp" android:height="${size}dp" android:viewportWidth="108" android:viewportHeight="108">\n${
  rects.map(([x, y, w, h, c]) => `  <path android:fillColor="${c}" android:pathData="M${r2(x)},${r2(y)}h${r2(w)}v${r2(h)}h${r2(-w)}z" />`).join('\n')}\n</vector>\n`;
const place = ([x, y, w, h, c]) => [18 + x * S, 18 + y * S, w * S, h * S, c];
const page = RECTS.slice(-8), stitches = [];
for (let y = 20 - 96 * 2; y < 640; y += 96) stitches.push([66, y, 14, 66, '#f6e9e4'], [-128, y, 208, 14, '#f6e9e4']);
writeFileSync(RES + 'drawable/icon_cover.xml', vector([[0, 0, 108, 108, '#9b1b27'], [0, 0, 18 + 104 * S, 108, '#741019'], ...stitches.map(place)]));
writeFileSync(RES + 'drawable/icon_page.xml', vector(page.map(place)));
writeFileSync(RES + 'drawable/icon_mono.xml', vector(page.slice(1).map(place)));
writeFileSync(RES + 'drawable/splash.xml', vector(page.map(place), 288));
writeFileSync(RES + 'mipmap-xxxhdpi/ic_launcher.png', png(192));
