import { copyFile, mkdir, rename, rm } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import type { Brief } from "../contracts.js";
import { atomicWrite, exists, fileHash, hashRecord, readRecord, within, writeRecord } from "../project/storage.js";

type Input = Brief["inputs"][number] & { linked?: boolean };
type Palette = { hex: string; share: number }[];
export type Reference = Omit<Input, "path" | "linked"> & {
  file: string;
  linked?: true;
  sourceName: string;
  sha256: string;
  preview?: string;
  image?: { width: number; height: number; orientation: number; format: string; palette: Palette };
};
type Observation = Record<string, unknown>;
const analysisVersion = 1;
const previewVersion = 1;

const extension = (file: string) => {
  const suffix = extname(file).toLowerCase();
  return /^\.[a-z0-9]{1,10}$/.test(suffix) ? suffix : ".bin";
};

async function copySnapshot(source: string, dest: string, sha256: string) {
  if (await exists(dest) && await fileHash(dest) === sha256) return;
  await mkdir(dirname(dest), { recursive: true });
  const temp = `${dest}.${randomUUID()}.tmp`;
  try {
    await copyFile(source, temp);
    if (await fileHash(temp) !== sha256) throw new Error(`Input changed while copying: ${source}`);
    await rename(temp, dest);
  } finally { await rm(temp, { force: true }); }
}

function palette(data: Buffer): Palette {
  const bins = new Map<number, { count: number; sums: [number, number, number] }>();
  let samples = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const entry = bins.get(key) ?? { count: 0, sums: [0, 0, 0] };
    entry.count++;
    entry.sums[0] += r;
    entry.sums[1] += g;
    entry.sums[2] += b;
    bins.set(key, entry);
    samples++;
  }
  return [...bins.values()].sort((a, b) => b.count - a.count).slice(0, 8).map(({ count, sums }) => ({
    hex: `#${sums.map((sum) => Math.round(sum / count).toString(16).padStart(2, "0")).join("")}`,
    share: Math.round(count / samples * 1000) / 1000,
  }));
}

export async function collectReferences(job: string, project: string, inputs: Input[], cache: string) {
  const references: Reference[] = [];
  const copied = new Map<string, string>();
  const images = new Map<string, Reference["image"]>();
  for (const { id, roles, allowedUse, path, linked } of inputs) {
    const source = resolve(project, path);
    const sha256 = await fileHash(source).catch((cause) => { throw new Error(`Cannot read reference ${id}: ${source}`, { cause }); });
    const file = linked ? source : (copied.get(sha256) ?? join(job, "assets", `${sha256}${extension(source)}`));
    if (!linked) {
      await copySnapshot(source, file, sha256);
      copied.set(sha256, file);
    }
    const preview = join(cache, "previews", `${sha256}-${previewVersion}.png`);
    const imageRecord = join(cache, "previews", `${sha256}-${previewVersion}.json`);
    let image = images.get(sha256) ?? await readRecord<Reference["image"]>(imageRecord);
    if (!image || !(await exists(preview))) {
      try {
        const data = await sharp(file).metadata();
        const width = data.autoOrient.width, height = data.autoOrient.height;
        const oriented = await sharp(file).rotate().resize({
          width: 1024, height: 1024, fit: "inside", withoutEnlargement: true,
        }).toColourspace("srgb").png().toBuffer();
        const sample = await sharp(oriented).resize(64, 64, { fit: "inside" }).ensureAlpha().raw().toBuffer();
        if (linked && await fileHash(file) !== sha256) throw new Error("Linked image changed during preprocessing");
        image = { width, height, format: data.format, orientation: data.orientation ?? 1, palette: palette(sample) };
        images.set(sha256, image);
        await atomicWrite(preview, oriented);
        await writeRecord(imageRecord, image);
      } catch (cause) {
        if (roles.includes("style") || roles.includes("subject")) {
          throw new Error(`Reference ${id} must be a readable image: ${source}`, { cause });
        }
      }
    }
    references.push({
      id, roles: [...new Set(roles)].sort() as Reference["roles"], allowedUse, sha256,
      sourceName: source.replaceAll("\\", "/").split("/").at(-1) ?? id,
      file: linked ? file : relative(job, file).replaceAll("\\", "/"),
      ...(linked ? { linked: true } : {}),
      ...(image ? { image, preview } : {}),
    });
  }
  if (!references.some((ref) => ref.roles.includes("style") && ref.image)) {
    throw new Error("Supply a readable style reference or select an image-backed profile");
  }
  return references;
}

export const referencePath = (job: string, ref: Reference) => ref.linked ? ref.file : within(job, ref.file);

export const analysisKey = (ref: Reference) => hashRecord([ref.sha256, analysisVersion, ref.roles]);
function observationPath(cache: string, ref: Reference) {
  return join(cache, "observations", `${analysisKey(ref)}.json`);
}

export function getObservation(cache: string, ref: Reference) {
  return readRecord<Observation>(observationPath(cache, ref));
}

export function saveObservation(cache: string, ref: Reference, observation: Observation) {
  return writeRecord(observationPath(cache, ref), observation);
}

export async function cropReference(job: string, ref: Reference, cache: string, box: [number, number, number, number]) {
  if (!ref.image) throw new Error(`Reference ${ref.id} has no image`);
  const [left, top, width, height] = box;
  if (!box.every(Number.isSafeInteger) || left < 0 || top < 0 || width < 1 || height < 1 ||
    left + width > ref.image.width || top + height > ref.image.height) throw new Error("Crop exceeds oriented image bounds");
  const file = join(cache, "crops", `${hashRecord([ref.sha256, box, previewVersion])}.png`);
  if (!(await exists(file))) {
    const source = referencePath(job, ref);
    if (await fileHash(source) !== ref.sha256) throw new Error(`Reference ${ref.id} changed`);
    const png = await sharp(source).autoOrient().extract({ left, top, width, height }).png().toBuffer();
    await atomicWrite(file, png);
  }
  return file;
}
