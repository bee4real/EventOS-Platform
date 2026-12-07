// Deletes the fake camera files written by global setup (they hold synthetic test QR codes).
import { removeCameraFiles } from './fake-camera.js';
import { GATE_PROJECTS } from './projects.js';

export default async function globalTeardown() {
  await removeCameraFiles(GATE_PROJECTS);
}
