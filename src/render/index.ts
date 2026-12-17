import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import type { Output, Scene } from '../contracts.js';
import { openBrowser, openBrowserScene } from './browser.js';
import { sceneFile } from './paths.js';

export type FrameContext = {
  frame: number;
  frames: number;
  time: number;
  fps: number;
  width: number;
  height: number;
  seed: number;
};

type FrameProgress = {
  scene: string;
  frame: number;
  completed: number;
  total: number;
  reused: boolean;
};

type FrameRequest = {
  root: string;
  cache: string;
  output: Output;
  scenes: Scene[];
  fingerprints: Record<string, string>;
  signal: AbortSignal;
  onProgress?: (event: FrameProgress) => void;
  importedMaster?: { width: number; height: number };
};

export async function fileDigest(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function frameName(frame: number) {
  return `${String(frame).padStart(6, '0')}.png`;
}

function openModule(file: string) {
  const worker = new Worker(new URL('./module-worker.js', import.meta.url), { workerData: { file }, execArgv: [] });
  let fault: Error | undefined;
  let pending: ((error: Error) => void) | undefined;
  worker.on('error', (error) => { fault = error; pending?.(error); });
  worker.on('exit', (code) => {
    fault ??= new Error(`Module renderer exited (code ${code})`);
    pending?.(fault);
  });
  return {
    capture(frame: FrameContext) {
      return new Promise<Uint8Array>((resolve, reject) => {
        if (fault) return reject(fault);
        const timeout = setTimeout(() => {
          reject(new Error('Module renderer exceeded 120 seconds for one frame.'));
          void worker.terminate();
        }, 120_000);
        pending = (error) => { clearTimeout(timeout); reject(error); };
        worker.once('message', ({ bytes, error }: { bytes?: Uint8Array; error?: string }) => {
          clearTimeout(timeout);
          pending = undefined;
          if (bytes) resolve(bytes);
          else reject(new Error(error ?? 'Module renderer returned no image data'));
        });
        worker.postMessage(frame);
      });
    },
    close: () => worker.terminate(),
  };
}

async function validateFrame(path: string) {
  try {
    const digest = await readFile(`${path}.sha256`, 'utf8');
    if (/^[a-f0-9]{64}$/.test(digest) && await fileDigest(path) === digest) return digest;
    return undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function writeFrame(path: string, input: Uint8Array, output: Output, importedMaster?: FrameRequest['importedMaster']) {
  const outputImage = sharp(input, { failOn: 'warning' });
  const { width, height, pages } = await outputImage.metadata();
  const nativeSize = width === output.width && height === output.height;
  const masterSize = importedMaster && width === importedMaster.width && height === importedMaster.height
    && output.width <= width && output.height <= height;
  if ((!nativeSize && !masterSize) || (pages ?? 1) !== 1) {
    const acceptedMaster = importedMaster ? ` or approved ${importedMaster.width} × ${importedMaster.height} master` : '';
    throw new Error(`Frame must be a single ${output.width} × ${output.height} image${acceptedMaster}, received ${width} × ${height} (${pages ?? 1} pages)`);
  }
  if (!nativeSize) {
    outputImage.resize(output.width, output.height, { fit: 'contain', background: '#00000000' });
  }
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await outputImage.toColourspace('srgb').ensureAlpha().png({ compressionLevel: 3 }).toFile(temp);
    const digest = await fileDigest(temp);
    await writeFile(`${temp}.sha256`, digest);
    await rename(temp, path);
    await rename(`${temp}.sha256`, `${path}.sha256`);
    return digest;
  } finally {
    await rm(temp, { force: true });
    await rm(`${temp}.sha256`, { force: true });
  }
}

function checkRenderRequest({ output, scenes }: FrameRequest) {
  const motion = output.format === 'mp4' || output.format === 'gif';
  const fps = output.fps ?? 1;
  if (!(Number.isSafeInteger(output.width) && output.width > 0 && Number.isSafeInteger(output.height) && output.height > 0)) {
    throw new Error('Frame dimensions must be positive integers.');
  }
  if (!Number.isFinite(fps) || fps <= 0 || (motion && output.fps === undefined)) {
    throw new Error('Motion rendering requires a positive frame rate.');
  }
  if (scenes.some(({ frames, seed }) => !Number.isSafeInteger(frames) || frames < 1 || (seed !== undefined && !Number.isSafeInteger(seed)))) {
    throw new Error('Scene frames must be positive integers and seeds must be integers.');
  }
  const total = scenes.reduce((sum, scene) => sum + scene.frames, 0);
  if (!scenes.length || total !== (motion ? output.frames : 1)) {
    throw new Error(`Scene frame counts sum to ${total}; expected ${motion ? output.frames : 1}.`);
  }
  if (new Set(scenes.map(({ id }) => id)).size !== scenes.length) {
    throw new Error('Scene IDs must be unique within an output.');
  }
  return { fps, total };
}

async function sourceSnapshot(root: string, scene: Scene, signal?: AbortSignal) {
  const files: { path: string; hash: string }[] = [];
  const capture = async (name: string) => {
    signal?.throwIfAborted();
    const path = await sceneFile(root, name);
    files.push({ path, hash: await fileDigest(path) });
  };
  if (scene.engine === 'frames') {
    for (let frame = 0; frame < scene.frames; frame++) {
      await capture(`${scene.source}/${frameName(frame)}`);
    }
  } else {
    await capture(scene.source);
  }
  for (const dependency of scene.dependencies ?? []) await capture(dependency);
  return files;
}

async function requireStableSource(root: string, scene: Scene, before: Awaited<ReturnType<typeof sourceSnapshot>>, directory: string) {
  let drift: unknown;
  try {
    const after = await sourceSnapshot(root, scene);
    const changed = before.find((file, index) => file.path !== after[index].path || file.hash !== after[index].hash);
    if (changed) drift = new Error(`Source or dependency changed during capture: ${changed.path}`);
  } catch (error) {
    drift = error;
  }
  if (drift) {
    await rm(directory, { force: true, recursive: true, maxRetries: 3 });
    throw new Error(`Scene ${scene.id}: production inputs changed during capture. Its frame cache was discarded. Finish the edits and retry.`, { cause: drift });
  }
}

export async function renderFrames(request: FrameRequest) {
  const { root, cache, scenes, output, fingerprints, signal, onProgress, importedMaster } = request;
  signal.throwIfAborted();
  const { fps, total } = checkRenderRequest(request);
  await mkdir(cache, { recursive: true });
  const frames: string[] = [];
  const frameDigests: string[] = [];
  let hits = 0;
  let rendered = 0;
  let writtenBytes = 0;
  let estimatedFrameBytes: number | undefined;
  const details: { id: string; key: string; reused: number; rendered: number; engine: string }[] = [];
  const started = performance.now();
  const browser = scenes.some((scene) => scene.engine === 'browser') ? await openBrowser() : undefined;
  const abortBrowser = () => { void browser?.browser.close().catch(() => undefined); };
  signal.addEventListener('abort', abortBrowser, { once: true });
  try {
    for (const scene of scenes) {
      signal.throwIfAborted();
      const snapshot = await sourceSnapshot(root, scene, signal);
      const source = snapshot[0].path;
      const inputs: string[] = [];
      for (const key of scene.inputKeys ?? []) {
        if (!Object.hasOwn(fingerprints, key)) throw new Error(`Scene ${scene.id}: missing approved fingerprint ${key}`);
        inputs.push(fingerprints[key]);
      }
      const engine = scene.engine ?? 'module';
      const engineVersion = engine === 'browser' ? browser!.version : `Node ${process.versions.node}`;
      const importedProof = engine === 'frames' && importedMaster
        && (importedMaster.width !== output.width || importedMaster.height !== output.height) ? importedMaster : undefined;
      const key = createHash('sha256').update(JSON.stringify([
        2, engine, engineVersion, sharp.versions, scene.id, scene.source, scene.frames,
        scene.seed ?? 0, output.width, output.height, fps, scene.dependencies, snapshot.map(({ hash }) => hash), scene.inputKeys, inputs,
        ...(importedProof ? [importedProof.width, importedProof.height] : []),
      ])).digest('hex');
      const directory = join(cache, key);
      await mkdir(directory, { recursive: true });
      const detail = { id: scene.id, key, reused: 0, rendered: 0, engine: engineVersion };
      details.push(detail);
      let capture: Awaited<ReturnType<typeof openBrowserScene>> | ReturnType<typeof openModule> | undefined;
      const abortCapture = () => { void capture?.close().catch(() => undefined); };
      signal.addEventListener('abort', abortCapture, { once: true });
      try {
        for (let frame = 0; frame < scene.frames; frame++) {
          signal.throwIfAborted();
          const path = join(directory, frameName(frame));
          const cachedDigest = await validateFrame(path);
          let digest: string;
          const reused = cachedDigest !== undefined;
          if (reused) {
            digest = cachedDigest;
            hits++;
            detail.reused++;
          } else {
            if (rendered % 16 === 0) {
              const { bsize, bavail } = await statfs(directory);
              const remainingBytes = bsize * bavail;
              const nextCheckpoint = bsize * 2 + (estimatedFrameBytes ?? 0);
              if (remainingBytes < nextCheckpoint) {
                throw new Error(`Frame cache has ${remainingBytes.toLocaleString()} bytes free and the next checkpoint needs about ${nextCheckpoint.toLocaleString()}. Free disk space and resume.`);
              }
            }
            if (!capture && engine === 'module') capture = openModule(source);
            if (!capture && engine === 'browser') capture = await openBrowserScene(browser!.browser, root, source, output);
            signal.throwIfAborted();
            const image = capture
              ? await capture.capture({ frame, frames: scene.frames, time: frame / fps, fps, width: output.width, height: output.height, seed: scene.seed ?? 0 })
              : await readFile(snapshot[frame].path);
            signal.throwIfAborted();
            digest = await writeFrame(path, image, output, importedProof);
            writtenBytes += (await stat(path)).size;
            estimatedFrameBytes = Math.round(writtenBytes / ++rendered);
            detail.rendered++;
          }
          frames.push(path);
          frameDigests.push(digest);
          onProgress?.({ scene: scene.id, frame, completed: frames.length, total, reused });
        }
      } catch (error) {
        signal.throwIfAborted();
        throw new Error(`Scene ${scene.id}, frame ${detail.rendered + detail.reused}: ${(error as Error).message}`, { cause: error });
      } finally {
        signal.removeEventListener('abort', abortCapture);
        try {
          await capture?.close();
        } finally {
          await requireStableSource(root, scene, snapshot, directory);
        }
      }
    }
    signal.throwIfAborted();
    return {
      frames, frameDigests, hits, rendered,
      details: { scenes: details, writtenBytes, estimatedFrameBytes, elapsedMs: Math.round(performance.now() - started) },
    };
  } finally {
    signal.removeEventListener('abort', abortBrowser);
    await browser?.browser.close();
  }
}
