import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, rename, rm, statfs } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const schemaVersion = 1;
export const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

export function canonical(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

export const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export const hashRecord = (value: unknown) => hash(canonical(value));

export async function fileHash(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export async function exists(file: string) {
  try { await lstat(file); return true; }
  catch (error) { if (isMissing(error)) return false; throw error; }
}

export async function atomicWrite(file: string, value: string | Buffer) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  const handle = await open(tmp, "wx");
  try {
    try { await handle.writeFile(value); await handle.sync(); }
    finally { await handle.close(); }
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function readJson(file: string): Promise<unknown> {
  try { return JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, "")); }
  catch (error) { throw new Error(`Cannot read JSON at ${file}: ${(error as Error).message}`, { cause: error }); }
}

export const writeJson = (file: string, value: unknown) => atomicWrite(file, `${JSON.stringify(value, null, 2)}\n`);

export async function readRecord<T>(file: string): Promise<T | undefined> {
  let bytes: string;
  try { bytes = await readFile(file, "utf8"); }
  catch (error) { if (isMissing(error)) return; throw error; }
  const record = JSON.parse(bytes);
  if (record?.version !== schemaVersion) throw new Error(`Unsupported schema version in ${file}`);
  return record.data as T;
}

export const writeRecord = (file: string, data: unknown) => writeJson(file, { version: schemaVersion, data });

export function within(root: string, path: string) {
  if (isAbsolute(path)) throw new Error(`Expected a relative path inside ${root}`);
  const absolute = resolve(root, path);
  const rel = relative(root, absolute);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`)) {
    throw new Error(`Path escapes ${root}: ${path}`);
  }
  return absolute;
}

export async function realWithin(root: string, path: string) {
  const rootReal = await realpath(root);
  const absolute = await realpath(within(rootReal, path));
  return within(rootReal, relative(rootReal, absolute));
}

export async function diskFree(path: string) {
  const stats = await statfs(path, { bigint: true });
  return Number(stats.bavail * stats.bsize);
}

type Owner = { pid: number; token: string };

async function endpoint(root: string) {
  const canonicalRoot = await realpath(root);
  const name = `sm24-${hash(process.platform === "win32" ? canonicalRoot.toLowerCase() : canonicalRoot).slice(0, 40)}`;
  if (process.platform === "win32") return "\\\\.\\pipe\\" + name;
  if (process.platform === "linux") return "\0" + name;
  return join(tmpdir(), name);
}

export async function currentOwner(root: string): Promise<Owner | undefined> {
  const path = await endpoint(root).catch((error) => {
    if (isMissing(error)) return undefined;
    throw error;
  });
  if (!path) return;
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path });
    let data = "";
    socket.setEncoding("utf8");
    socket.setTimeout(1_000, () => socket.destroy(new Error("Timed out reading the job mutex")));
    socket.on("data", (chunk: string) => {
      data += chunk;
      if (data.length > 200) socket.destroy(new Error("Invalid job mutex response"));
    });
    socket.once("end", () => {
      try {
        const owner = JSON.parse(data) as Owner;
        if (!Number.isSafeInteger(owner.pid) || owner.pid < 1 || !/^[0-9a-f-]{36}$/.test(owner.token)) {
          throw new Error("Invalid job mutex owner");
        }
        resolve(owner);
      } catch (error) { reject(error); }
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") resolve(undefined);
      else reject(error);
    });
  });
}

export function cancelFile(root: string, token: string) {
  return join(root, `cancel-${token}`);
}

export async function withLock<T>(root: string, work: (owner: Owner) => Promise<T>): Promise<T> {
  await mkdir(root, { recursive: true });
  const path = await endpoint(root);
  const owner = { pid: process.pid, token: randomUUID() };
  // Hold a local OS mutex for the lifetime of the operation. Windows and Linux
  // release it on process exit even if the script dies between checkpoints.
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.end(JSON.stringify(owner));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.removeListener("error", reject);
      resolve();
    });
  }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE" || (process.platform === "win32" && error.code === "EACCES")) {
      throw new Error("Already active. Retry after the operation finishes or request cancellation.", { cause: error });
    }
    throw error;
  });
  try {
    return await work(owner);
  } finally {
    try { await rm(cancelFile(root, owner.token), { force: true }); }
    finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  }
}
