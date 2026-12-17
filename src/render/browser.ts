import { createRequire } from 'node:module';
import { extname, relative, sep } from 'node:path';
import type { Browser } from 'playwright';
import type { FrameContext } from './index.js';
import { sceneFile } from './paths.js';

const localRequire = createRequire(import.meta.url);
const sceneOrigin = 'http://sm24.local';
const mime: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
  '.otf': 'font/otf', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  '.json': 'application/json', '.wasm': 'application/wasm',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg',
};

export async function openBrowser() {
  let playwright: typeof import('playwright');
  try {
    playwright = await import('playwright');
  } catch (error) {
    throw new Error('Browser scenes need Playwright. Install the optional browser dependency or supply a native module or PNG frames.', { cause: error });
  }
  const config = playOptions();
  const errors: string[] = [];
  for (const options of config) {
    try {
      const browser = await playwright.chromium.launch({ headless: true, args: ['--force-color-profile=srgb'], ...options });
      return { browser, version: `Playwright ${localRequire('playwright/package.json').version}, Chromium ${browser.version()}` };
    } catch (error) {
      errors.push((error as Error).message.split('\n')[0]);
    }
  }
  throw new Error(`Chromium could not start. Install with npx playwright install chromium or select an existing executable with SM24_CHROMIUM. ${errors.join(' | ')}`);
}

function playOptions() {
  const executablePath = process.env.SM24_CHROMIUM;
  if (executablePath) return [{ executablePath }];
  return [{}, { channel: 'chrome' }, { channel: 'msedge' }];
}

export async function openBrowserScene(browser: Browser, root: string, file: string, viewport: { width: number; height: number }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== sceneOrigin) {
      errors.push(`External resource: ${url.host}${url.pathname}`);
      return route.abort();
    }
    let path: string;
    try {
      path = await sceneFile(root, decodeURIComponent(url.pathname.slice(1)));
    } catch {
      errors.push(`Missing local browser resource: ${url.pathname}`);
      return route.fulfill({ status: 404, body: 'Scene asset not found' });
    }
    return route.fulfill({ path, contentType: mime[extname(path).toLowerCase()] ?? 'application/octet-stream' });
  });
  const uri = relative(root, file).split(sep).map(encodeURIComponent).join('/');
  try {
    await page.goto(`${sceneOrigin}/${uri}`, { waitUntil: 'load' });
    await page.waitForFunction(() => typeof Reflect.get(globalThis, 'renderFrame') === 'function', undefined, { timeout: 30_000 })
      .catch((error: unknown) => { throw new Error('Browser scene did not expose globalThis.renderFrame(context) within 30 seconds.', { cause: error }); });
    if (errors.length) throw new Error(errors[0]);
  } catch (error) {
    await context.close();
    if (errors.length) throw new Error(errors[0], { cause: error });
    throw error;
  }
  return {
    async capture(frame: FrameContext) {
      // The scene controls its own clock and awaits resources or shader preparation.
      const render = page.evaluate(async (frame) => {
        const scene = globalThis as typeof globalThis & {
          renderFrame?: (frame: FrameContext) => unknown;
        };
        if (typeof scene.renderFrame !== 'function') throw new Error('Browser scene must define globalThis.renderFrame(context)');
        await document.fonts.ready;
        await scene.renderFrame(frame);
        await document.fonts.ready;
        const failed = Array.from(document.fonts).find((font) => font.status === 'error');
        if (failed) throw new Error(`Font could not load: ${failed.family}`);
        await new Promise<void>((complete) => requestAnimationFrame(() => requestAnimationFrame(() => complete())));
      }, frame);
      let timeout: ReturnType<typeof setTimeout>;
      const deadline = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Browser renderer exceeded 120 seconds for one frame.')), 120_000);
      });
      try {
        await Promise.race([render, deadline]);
      } finally {
        clearTimeout(timeout!);
      }
      if (errors.length) throw new Error(errors[0]);
      return page.screenshot({ omitBackground: true });
    },
    close: () => context.close(),
  };
}
