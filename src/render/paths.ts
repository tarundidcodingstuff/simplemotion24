import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export async function scenePath(root: string, name: string) {
  if (!name || isAbsolute(name) || /[:\0]/.test(name)) {
    throw new Error(`Expected a relative production path: ${name}`);
  }
  const file = await realpath(resolve(root, name));
  const location = relative(await realpath(root), file);
  if (location === '..' || location.startsWith(`..${sep}`) || isAbsolute(location)) {
    throw new Error(`Production path leaves the job directory: ${name}`);
  }
  return file;
}

export async function sceneFile(root: string, name: string) {
  const file = await scenePath(root, name);
  if (!(await stat(file)).isFile()) throw new Error(`Expected a production file: ${name}`);
  return file;
}
