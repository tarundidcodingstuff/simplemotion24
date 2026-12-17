import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rename } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { delimiter, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const requireHere = createRequire(import.meta.url);

function find(command: string): string | undefined {
  const extensions = process.platform === 'win32' && !extname(command)
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';')
    : [''];
  const dirs = isAbsolute(command) ? [''] : (process.env.PATH ?? '').split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const extension of extensions) {
      const path = resolve(dir.replace(/^"|"$/g, ''), command + extension.toLowerCase());
      try {
        if (statSync(path).isFile()) return path;
      } catch {
        continue;
      }
    }
  }
}

function tool(command: string, version: string) {
  const path = find(command);
  if (!path) return { found: false, usable: false, message: `"${command}" was not found.` };
  if (process.platform === 'win32' && /\.(bat|cmd)$/i.test(path)) {
    return { found: true, path, usable: undefined, message: 'A shell shim is present. Run the host from its usual shell.' };
  }
  try {
    const output = execFileSync(path, [version], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    return { found: true, path, usable: true, version: output.trim().split(/\r?\n/, 1)[0] };
  } catch {
    return { found: true, path, usable: false, message: 'The executable did not respond to its version flag.' };
  }
}

function optionalPackage(name: string, resolveFrom = requireHere) {
  try {
    return { found: true, path: resolveFrom.resolve(name) };
  } catch {
    return { found: false };
  }
}

export function detectHosts() {
  return { codex: tool('codex', '--version'), claude: tool('claude', '--version') };
}

export async function diagnostics(projectRoot: string) {
  const ffmpeg = tool(process.env.SM24_FFMPEG ?? 'ffmpeg', '-version');
  const ffprobe = tool(process.env.SM24_FFPROBE ?? 'ffprobe', '-version');
  const playwright = optionalPackage('playwright');
  let chromium: { found: boolean; usable?: boolean; path?: string; version?: string } = { found: false };
  const configured = process.env.SM24_CHROMIUM;
  if (playwright.found) {
    try {
      const { chromium: browserType } = requireHere('playwright') as typeof import('playwright');
      const path = configured || browserType.executablePath();
      chromium = { found: existsSync(path), usable: false, ...(configured ? { path } : {}) };
      const browser = await browserType.launch({ headless: true, executablePath: configured, timeout: 4000 });
      try {
        chromium = { ...chromium, found: true, usable: true, version: browser.version() };
      } finally {
        await browser.close();
      }
    } catch {
      // The bundled shell may be missing even when an existing system browser is available.
    }
  }
  const installations = [process.env.LOCALAPPDATA, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]
    .filter((directory): directory is string => Boolean(directory));
  const windowsBrowser = (relativePath: string) => installations.map(directory => join(directory, relativePath))
    .find(path => existsSync(path));
  const chrome = find('chrome') ?? windowsBrowser(join('Google', 'Chrome', 'Application', 'chrome.exe'));
  const edge = find('msedge') ?? windowsBrowser(join('Microsoft', 'Edge', 'Application', 'msedge.exe'));
  let sharp;
  try {
    const versions: Record<string, string> = requireHere('sharp').versions;
    sharp = { found: true, version: versions.sharp, libvips: versions.vips };
  } catch (error) {
    sharp = { found: false, message: (error as Error).message.split(/\r?\n/, 1)[0] };
  }
  const projectRequire = createRequire(join(projectRoot, 'package.json'));
  return {
    node: { executable: process.execPath, version: process.version, platform: process.platform, arch: process.arch },
    hosts: detectHosts(),
    tools: {
      sharp, ffmpeg, ffprobe, playwright, chromium, chrome, edge,
      sculta: tool(process.env.SM24_SCULTA ?? 'sculta', '--version'),
      three: optionalPackage('three', projectRequire),
      motionCanvas: optionalPackage('@motion-canvas/core', projectRequire),
    },
  };
}

async function ownedDirectory(path: string) {
  try {
    await mkdir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (!(await lstat(path)).isDirectory()) throw new Error(`Runtime directory "${path}" is not a plain directory.`);
  }
}

function npmInvocation(): [string, string[]] {
  const bundled = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const script = [process.env.npm_execpath, bundled].find(path => path && isAbsolute(path)
    && path.endsWith('npm-cli.js') && existsSync(path));
  if (script) return [process.execPath, [script]];
  if (process.platform !== 'win32') return ['npm', []];
  throw new Error('npm-cli.js is missing. Install the local npm package outside the npx cache and rerun install.');
}

export async function persistentCli(packageRoot: string, projectRoot?: string): Promise<string> {
  const cli = join(packageRoot, 'dist', 'cli.js');
  const cliBytes = await readFile(cli).catch(() => {
    throw new Error(`Runtime "${cli}" is missing. Build the package first or install a built npm tarball.`);
  });
  if (!packageRoot.split(sep).includes('_npx')) return cli;

  const pkg: { name: string; version: string } = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
  const npxLock = await readFile(resolve(packageRoot, '..', '..', 'package-lock.json')).catch(() => Buffer.alloc(0));
  const hash = createHash('sha256').update(cliBytes).update(npxLock).digest('hex').slice(0, 16);
  const data = projectRoot
    ? join(projectRoot, '.simplemotion24')
    : join(process.env.LOCALAPPDATA || join(homedir(), '.local', 'share'), 'simplemotion24');
  await mkdir(dirname(data), { recursive: true });
  await ownedDirectory(data);
  const runtimes = join(data, 'installed-runtimes');
  await ownedDirectory(runtimes);
  const destination = join(runtimes, `${pkg.version}-${hash}`);
  const relativeCli = join('node_modules', pkg.name, 'dist', 'cli.js');
  const installed = join(destination, relativeCli);
  if (existsSync(installed)) return installed;
  const stage = await mkdtemp(join(runtimes, 'staging-'));
  const [runner, prefix] = npmInvocation();
  try {
    await execute(runner, [
      ...prefix, 'install', '--prefix', stage, '--install-links', '--no-audit', '--no-fund',
      '--omit=dev', '--prefer-offline', '--save-exact', packageRoot,
    ], { windowsHide: true, timeout: 240_000, maxBuffer: 2 * 1024 * 1024 });
    if (!existsSync(join(stage, relativeCli))) throw new Error('npm did not install a complete runtime.');
    try {
      await rename(stage, destination);
    } catch (error) {
      if (!existsSync(installed)) throw error;
    }
  } catch (error) {
    const last = (error as Error).message.trim().split(/\r?\n/).slice(-8).join('\n');
    throw new Error(`Could not persist the npx runtime. Staging files are at "${stage}".\n${last}`);
  }
  return installed;
}

export async function installBrowser(cli: string): Promise<{ kind: string; version: string }> {
  const requireRuntime = createRequire(cli);
  let browserCli: string;
  try {
    const manifest = requireRuntime.resolve('playwright/package.json');
    const packageInfo: { bin: { playwright: string } } = JSON.parse(await readFile(manifest, 'utf8'));
    browserCli = join(dirname(manifest), packageInfo.bin.playwright);
  } catch {
    throw new Error('Playwright is missing. Reinstall the package with optional dependencies or install Playwright in the same npm prefix.');
  }
  try {
    await execute(process.execPath, [browserCli, 'install', '--only-shell', 'chromium'], {
      windowsHide: true, timeout: 600_000, maxBuffer: 2 * 1024 * 1024,
    });
  } catch (error) {
    throw new Error(`Chromium installation failed. ${(error as Error).message.trim().split(/\r?\n/).slice(-8).join('\n')}`);
  }
  const { chromium } = requireRuntime('playwright') as typeof import('playwright');
  const shell = await chromium.launch({ headless: true, timeout: 15_000 }).catch((error: Error) => {
    throw new Error(`The installed Chromium headless shell could not launch. ${error.message.split(/\r?\n/, 1)[0]}`);
  });
  try {
    return { kind: 'Chromium headless shell', version: shell.version() };
  } finally {
    await shell.close();
  }
}
