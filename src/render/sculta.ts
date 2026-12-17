import { randomUUID } from 'node:crypto';
import { link, open, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { runTool } from '../export/process.js';

export async function inspectGlb(file: string) {
  const handle = await open(file, 'r');
  try {
    const header = Buffer.alloc(20);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const { size } = await handle.stat();
    const jsonLength = header.readUInt32LE(12);
    if (bytesRead !== 20 || header.toString('ascii', 0, 4) !== 'glTF' || header.readUInt32LE(4) !== 2
      || header.readUInt32LE(8) !== size || header.toString('ascii', 16, 20) !== 'JSON'
      || jsonLength > size - header.length || jsonLength > 20 * 1024 * 1024) {
      throw new Error('Invalid or unsupported GLB 2.0 mesh header.');
    }
    const json = Buffer.alloc(jsonLength);
    const block = await handle.read(json, 0, jsonLength, header.length);
    if (block.bytesRead !== jsonLength) throw new Error('Incomplete GLB JSON chunk.');
    const glb = JSON.parse(json.toString('utf8')) as {
      nodes?: { name?: string; mesh?: number }[];
      meshes?: { primitives?: { attributes?: { NORMAL?: number } }[] }[];
    };
    if (!glb.meshes?.length) throw new Error('GLB contains no mesh geometry.');
    return {
      bytes: size,
      parts: (glb.nodes ?? []).filter((node) => node.mesh !== undefined).map((node) => node.name ?? ''),
      meshes: glb.meshes.length,
      hasNormals: glb.meshes.every((mesh) =>
        mesh.primitives?.length && mesh.primitives.every((primitive) => primitive.attributes?.NORMAL !== undefined)),
    };
  } finally {
    await handle.close();
  }
}

export async function exportScultaGlb({ source, file, signal, command = process.env.SM24_SCULTA ?? 'sculta', commandArgs = [] }: {
  source: string;
  file: string;
  signal: AbortSignal;
  command?: string;
  commandArgs?: string[];
}) {
  let version: string;
  try {
    version = (await runTool(command, [...commandArgs, '--version'], { signal })).trim();
  } catch (error) {
    signal.throwIfAborted();
    throw new Error('Sculta is an optional external CLI. Install it separately, or use another source of mesh geometry.', { cause: error });
  }
  const staging = join(dirname(file), `sculta-${randomUUID()}.glb`);
  try {
    await runTool(command, [...commandArgs, 'eval', '--strict', '--scene', '--out', staging, source], { signal });
    const mesh = await inspectGlb(staging);
    signal.throwIfAborted();
    await link(staging, file);
    return { ...mesh, version };
  } finally {
    await rm(staging, { force: true });
  }
}
