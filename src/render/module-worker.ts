import { parentPort, workerData } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import type { FrameContext } from './index.js';

if (!parentPort) throw new Error('Rendering worker requires a parent port');
const port = parentPort;
const scene = await import(pathToFileURL(workerData.file).href);
const renderFrame: (frame: FrameContext) => unknown = scene.renderFrame ?? scene.default;
if (typeof renderFrame !== 'function') {
  throw new Error('A module scene must export renderFrame(context) or a default function.');
}

port.on('message', async (frame: FrameContext) => {
  try {
    const result = await renderFrame(frame);
    if (typeof result === 'string') {
      if (!result.trimStart().startsWith('<')) throw new Error('Return SVG text or image bytes from renderFrame.');
      port.postMessage({ bytes: Buffer.from(result) });
      return;
    }
    if (!(result instanceof Uint8Array)) throw new Error('Return SVG text or image bytes from renderFrame.');
    port.postMessage({ bytes: result });
  } catch (error) {
    port.postMessage({ error: (error as Error).message ?? String(error) });
  }
});
