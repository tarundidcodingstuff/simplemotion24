import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { detectHosts, diagnostics, installBrowser, persistentCli } from './tools.js';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const marker = '.simplemotion24-manifest.json';
const names = ['simplemotion24', 'simplemotion24-profile'] as const;
const hostNames = ['codex', 'claude'] as const;
type Host = typeof hostNames[number];
type Files = Record<string, Buffer>;
type Manifest = { schema: 1; owner: 'simplemotion24'; version: string; files: Record<string, string> };
type Options = { root: string; scope: 'user' | 'project'; host: Host | 'both' | 'auto'; browser: boolean };

function options(args: string[]): Options {
  const { values } = parseArgs({
    args,
    options: { root: { type: 'string' }, user: { type: 'boolean' }, host: { type: 'string' }, 'with-browser': { type: 'boolean' } },
  });
  const host = values.host ?? 'auto';
  if (host !== 'codex' && host !== 'claude' && host !== 'both' && host !== 'auto') {
    throw new Error('--host accepts codex, claude, both, or auto.');
  }
  if (values.user && values.root) throw new Error('--root selects a project and cannot be combined with --user.');
  return {
    root: resolve(values.root ?? process.cwd()),
    scope: values.user ? 'user' : 'project',
    host,
    browser: Boolean(values['with-browser']),
  };
}

function hostBase(host: Host, option: Options): string {
  if (option.scope === 'project') return join(option.root, host === 'codex' ? '.agents' : '.claude');
  if (host === 'claude' && process.env.CLAUDE_CONFIG_DIR) return resolve(process.env.CLAUDE_CONFIG_DIR);
  return join(homedir(), host === 'codex' ? '.agents' : '.claude');
}

async function stat(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function directory(path: string) {
  const entry = await stat(path);
  if (entry && !entry.isDirectory()) throw new Error(`Expected directory without redirection at "${path}".`);
  return Boolean(entry);
}

async function ensureScope(roots: string[]) {
  for (const root of roots) {
    if (!await directory(dirname(root))) await mkdir(dirname(root), { recursive: true });
    if (!await directory(root)) await mkdir(root);
  }
}

async function contents(root: string, dir = root): Promise<Files> {
  const files: Files = Object.create(null);
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) {
      const nested = await contents(root, path);
      if (!Object.keys(nested).length) throw new Error(`Empty directory "${path}" exists in the skill.`);
      Object.assign(files, nested);
    } else if (item.isFile()) {
      files[relative(root, path).split(sep).join('/')] = await readFile(path);
    } else {
      throw new Error(`Non-file entry "${path}" exists in the skill.`);
    }
  }
  return files;
}

function hashes(files: Files): Record<string, string> {
  return Object.fromEntries(Object.keys(files).sort().map(key => [
    key, createHash('sha256').update(files[key]).digest('hex'),
  ]));
}

async function inspect(target: string): Promise<{ files: Files; manifest: Manifest } | undefined> {
  try {
    if (!await directory(target)) return undefined;
    if (!(await stat(join(target, marker)))?.isFile()) throw new Error('ownership manifest is missing');
    const files = await contents(target);
    const manifest: Manifest = JSON.parse(files[marker].toString('utf8'));
    if (manifest.schema !== 1 || manifest.owner !== 'simplemotion24' || typeof manifest.version !== 'string'
        || !manifest.files || typeof manifest.files !== 'object') {
      throw new Error('ownership manifest is invalid');
    }
    const actual = hashes(Object.fromEntries(Object.entries(files).filter(([key]) => key !== marker)));
    const differences = new Set([...Object.keys(actual), ...Object.keys(manifest.files)]);
    const changed = [...differences].filter(key => actual[key] !== manifest.files[key]);
    if (changed.length) throw new Error(`files were changed, added, or removed: ${changed.slice(0, 5).join(', ')}`);
    return { files, manifest };
  } catch (error) {
    throw new Error(`Preserved "${target}": ${(error as Error).message}. Move the folder aside to resolve the conflict.`);
  }
}

function launcher(cli: string): Buffer {
  return Buffer.from(`'use strict';
const { pathToFileURL } = require('node:url');
const { existsSync } = require('node:fs');
const cli = ${JSON.stringify(cli)};
if (!existsSync(cli)) {
  console.error('simplemotion24 runtime is missing. Reinstall the skill from the local npm package.');
  process.exitCode = 1;
} else {
  process.argv[1] = cli;
  import(pathToFileURL(cli).href).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
`);
}

async function stageSkill(path: string, files: Files) {
  await mkdir(path);
  const written: string[] = [];
  try {
    for (const [file, bytes] of Object.entries(files)) {
      const destination = join(path, file);
      await mkdir(dirname(destination), { recursive: true });
      written.push(file);
      await writeFile(destination, bytes, { flag: 'wx' });
    }
  } catch (error) {
    await removeFiles(path, written).catch(() => undefined);
    throw error;
  }
}

async function removeFiles(root: string, keys: string[]) {
  const parents = new Set<string>();
  for (const key of keys) {
    const path = resolve(root, key);
    if (!path.startsWith(root + sep)) throw new Error(`Unsafe skill file "${path}".`);
    await unlink(path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    for (let parent = dirname(path); parent !== root; parent = dirname(parent)) parents.add(parent);
  }
  for (const dir of [...parents].sort((a, b) => b.length - a.length)) await rmdir(dir);
  await rmdir(root);
}

async function reconcile(target: string, previous: Files | undefined, next: Files | undefined): Promise<string> {
  if (!previous && !next) return 'absent';
  if (previous && next) {
    const old = hashes(previous);
    const current = hashes(next);
    if (JSON.stringify(old) === JSON.stringify(current)) return 'current';
  }

  const suffix = `${basename(target)}-${randomUUID()}`;
  const stage = join(dirname(dirname(target)), `.simplemotion24-new-${suffix}`);
  const backup = join(dirname(dirname(target)), `.simplemotion24-previous-${suffix}`);
  if (next) await stageSkill(stage, next);
  let backedUp = false;
  try {
    if (previous) {
      await rename(target, backup);
      backedUp = true;
      const captured = await inspect(backup);
      if (!captured || JSON.stringify(hashes(captured.files)) !== JSON.stringify(hashes(previous))) {
        throw new Error(`Skill "${target}" changed while the installer was running. Retrying preserves the newer files.`);
      }
    }
    if (next) await rename(stage, target);
  } catch (error) {
    if (backedUp) await rename(backup, target);
    if (next) await removeFiles(stage, Object.keys(next));
    throw error;
  }

  if (previous) {
    try {
      await removeFiles(backup, Object.keys(previous));
    } catch (error) {
      throw new Error(`Skill change applied. Review remaining files in "${backup}": ${(error as Error).message}`);
    }
  }
  return !next ? 'removed' : previous ? 'updated' : 'installed';
}

async function selectHosts(option: Options, command: string): Promise<Host[]> {
  if (option.host === 'both') return [...hostNames];
  if (option.host !== 'auto') return [option.host];
  const installed: Host[] = [];
  for (const host of hostNames) {
    const root = join(hostBase(host, option), 'skills');
    if (await stat(join(root, names[0])) || await stat(join(root, names[1]))) installed.push(host);
  }
  if (installed.length && command !== 'install') return installed;
  const detected = detectHosts();
  const choices = hostNames.filter(host => installed.includes(host) || detected[host].found);
  return choices.length ? choices : ['codex'];
}

export async function hostCommand(command: string, args: string[]): Promise<unknown> {
  const option = options(args);
  if (option.browser && command !== 'install' && command !== 'update') {
    throw new Error('--with-browser is available on install and update.');
  }
  const hosts = await selectHosts(option, command);
  const roots = hosts.map(host => join(hostBase(host, option), 'skills'));
  if (command === 'doctor') return { ...await diagnostics(option.root), scope: option.scope, skillRoots: roots };
  if (!['install', 'update', 'uninstall'].includes(command)) throw new Error(`Unknown host command "${command}".`);
  const selectedRoots = [];
  for (const root of roots) {
    if (await directory(dirname(root)) && await directory(root)) selectedRoots.push(root);
  }
  if (command !== 'uninstall') {
    await ensureScope(roots);
    selectedRoots.splice(0, selectedRoots.length, ...roots);
  }
  const locks: string[] = [];
  try {
    for (const root of [...new Set(selectedRoots)].sort()) {
      const lock = join(root, '.simplemotion24-install-lock');
      try {
        await mkdir(lock);
        locks.push(lock);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        throw new Error(`Installer already owns "${lock}". If an installer was interrupted, remove the empty lock after confirming it stopped.`);
      }
    }
    const targets = selectedRoots.flatMap(root => names.map(name => ({ name, target: join(root, name) })));
    const checked = await Promise.all(targets.map(async item => ({ ...item, previous: await inspect(item.target) })));
    const pkg: { version: string } = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'));
    const action = command !== 'uninstall';
    const cli = action ? await persistentCli(packageRoot, option.scope === 'user' ? undefined : option.root) : undefined;
    let browser: Awaited<ReturnType<typeof installBrowser>> | undefined;
    if (option.browser && cli) browser = await installBrowser(cli);
    const desired = new Map<string, Files>();
    if (cli) {
      for (const name of names) {
        const files = await contents(join(packageRoot, 'skills', name));
        if (!files['SKILL.md']) throw new Error(`Packaged skill "${name}" is missing SKILL.md.`);
        files['run.cjs'] = launcher(cli);
        const manifest: Manifest = { schema: 1, owner: 'simplemotion24', version: pkg.version, files: hashes(files) };
        files[marker] = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
        desired.set(name, files);
      }
    }
    const skills = [];
    for (const { name, target, previous } of checked) {
      skills.push({ name, path: target, status: await reconcile(target, previous?.files, desired.get(name)) });
    }
    return { scope: option.scope, hosts, version: pkg.version, cli, browser, skills };
  } finally {
    await Promise.all(locks.map(lock => rmdir(lock)));
  }
}
