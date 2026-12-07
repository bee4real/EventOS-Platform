// Fake camera feeds for the gate end-to-end test (Stage 11 D4). Chromium plays a .y4m file
// as its camera when launched with --use-file-for-fake-video-capture, so the real scanner
// library decodes a real QR code through the real camera path. Y4M is raw YUV 4:2:0, so a
// QR code is drawn straight into the luma plane with no image encoder.
//
// Each Playwright project gets its own file (and its own synthetic test ticket). The files
// live in the OS temp folder, never in the repository, and global teardown deletes them.
import { writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import QRCode from 'qrcode';

const WIDTH = 640;
const HEIGHT = 480;
const QUIET_ZONE = 4; // modules of white around the code

export const cameraFile = (projectName) => join(tmpdir(), `eventos-e2e-camera-${projectName}.y4m`);

export function writeQrCameraFile(path, text) {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const span = modules.size + QUIET_ZONE * 2;
  const scale = Math.floor((Math.min(WIDTH, HEIGHT) * 0.8) / span);
  const left = Math.floor((WIDTH - span * scale) / 2);
  const top = Math.floor((HEIGHT - span * scale) / 2);

  const luma = Buffer.alloc(WIDTH * HEIGHT, 235); // white background
  for (let row = 0; row < modules.size; row += 1) {
    for (let col = 0; col < modules.size; col += 1) {
      if (!modules.get(row, col)) continue;
      const y0 = top + (row + QUIET_ZONE) * scale;
      const x0 = left + (col + QUIET_ZONE) * scale;
      for (let y = y0; y < y0 + scale; y += 1)
        luma.fill(16, y * WIDTH + x0, y * WIDTH + x0 + scale);
    }
  }
  const chroma = Buffer.alloc((WIDTH / 2) * (HEIGHT / 2), 128); // no colour
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, chroma, chroma]);
  const header = Buffer.from(`YUV4MPEG2 W${WIDTH} H${HEIGHT} F10:1 Ip A1:1 C420jpeg\n`);
  writeFileSync(path, Buffer.concat([header, frame, frame]));
}

export async function removeCameraFiles(projectNames) {
  await Promise.all(projectNames.map((name) => rm(cameraFile(name), { force: true })));
}
