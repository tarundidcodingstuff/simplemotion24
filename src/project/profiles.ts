import { copyFile, mkdir, readdir, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { extname, join, resolve } from "node:path";
import sharp from "sharp";
import { id, profileBindingsSchema, profileSchema, profileTransferSchema, versions, type ProfileInput } from "../contracts.js";
import { exists, fileHash, hashRecord, isMissing, readRecord, within, withLock, writeJson, writeRecord } from "./storage.js";

type Image = { file: string; permission: "copy" | "link"; sha256: string };
export type Profile = Omit<ProfileInput, "images"> & { id: string; revision: number; savedAt: string; images: Image[] };
type ProfileHead = { revision: number; name: string };

export function dataHome() {
  return resolve(process.env.SM24_DATA_HOME ?? join(process.env.LOCALAPPDATA ?? join(homedir(), ".local", "share"), "simplemotion24"));
}

const directory = (profileId: string) => join(dataHome(), "profiles", id.parse(profileId));
const mutex = (profileId: string) => join(dataHome(), "profile-locks", id.parse(profileId));
const relativeImage = (profile: string, image: Image) => image.permission === "link" ? image.file : within(directory(profile), image.file);

export async function listProfiles() {
  const parent = join(dataHome(), "profiles");
  const entries = await readdir(parent, { withFileTypes: true }).catch((error) => {
    if (isMissing(error)) return [];
    throw error;
  });
  const result = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !id.safeParse(entry.name).success) continue;
    const head = await readRecord<ProfileHead>(join(directory(entry.name), "head.json"));
    if (head) result.push({ id: entry.name, ...head });
  }
  return result.sort((a, b) => a.id.localeCompare(b.id));
}

export async function getProfile(profileId: string, revision?: number) {
  const dir = directory(profileId);
  const head = await readRecord<ProfileHead>(join(dir, "head.json"));
  if (!head) throw new Error(`Unknown profile ${profileId}`);
  const version = versions.parse(revision ?? head.revision);
  if (version > head.revision) throw new Error(`Unknown revision ${version} of profile ${profileId}`);
  const profile = await readRecord<Profile>(join(dir, "versions", `${version}.json`));
  if (!profile) throw new Error(`Profile revision file is missing: ${profileId} v${version}`);
  return profile;
}

export async function inspectProfile(profileId: string, revision?: number) {
  const profile = await getProfile(profileId, revision);
  const images = await Promise.all(profile.images.map(async (image) => {
    const path = relativeImage(profileId, image);
    const actual = await fileHash(path).catch((error) => {
      if (isMissing(error)) return;
      throw error;
    });
    return { ...image, path, availability: actual === image.sha256 ? "verified" : actual ? "changed" : "missing" };
  }));
  return { ...profile, images };
}

export async function saveProfile(profileId: string, raw: unknown, root: string, createOnly = false) {
  const dir = directory(profileId);
  const input = profileSchema.parse(raw);
  return withLock(mutex(profileId), async () => {
    const head = await readRecord<ProfileHead>(join(dir, "head.json"));
    if (createOnly && head) throw new Error(`Profile already exists: ${profileId}`);
    const images: Image[] = [];
    for (const image of input.images) {
      const path = resolve(root, image.path);
      const sha256 = await fileHash(path);
      if (image.sha256 && sha256 !== image.sha256) throw new Error(`Relinked image has a different hash: ${path}`);
      await sharp(path).resize(32, 32, { fit: "inside" }).png().toBuffer().catch((cause) => {
        throw new Error(`Profile needs readable image bytes: ${path}`, { cause });
      });
      if (image.permission === "link") {
        images.push({ file: path, sha256, permission: "link" });
        continue;
      }
      const ext = extname(path).toLowerCase();
      const file = `images/${sha256}${/^\.[a-z0-9]{1,10}$/.test(ext) ? ext : ".img"}`;
      const dest = within(dir, file);
      await mkdir(join(dir, "images"), { recursive: true });
      if (!(await exists(dest)) || await fileHash(dest) !== sha256) {
        const temp = `${dest}.${randomUUID()}.tmp`;
        try {
          await copyFile(path, temp);
          if (await fileHash(temp) !== sha256) throw new Error(`Image changed while saving: ${path}`);
          await rename(temp, dest);
        } finally { await rm(temp, { force: true }); }
      }
      images.push({ file, sha256, permission: "copy" });
    }
    const revision = (head?.revision ?? 0) + 1;
    const profile: Profile = { ...input, images, id: profileId, revision, savedAt: new Date().toISOString() };
    await writeRecord(join(dir, "versions", `${revision}.json`), profile);
    await writeRecord(join(dir, "head.json"), { revision, name: profile.name });
    return { id: profileId, revision };
  });
}

export async function duplicateProfile(source: string, dest: string, root: string) {
  const profile = await inspectProfile(source);
  const { id: _source, revision: _revision, savedAt: _saved, images, ...style } = profile;
  return saveProfile(dest, {
    ...style, name: `${style.name} copy`,
    images: images.map(({ path, permission, sha256 }) => ({ path, permission, sha256 })),
  }, root, true);
}

export async function projectProfile(selection: NonNullable<import("../contracts.js").Brief["profile"]>) {
  const profile = await inspectProfile(selection.id, selection.revision);
  const overrides = selection.overrides ?? {};
  for (const key of Object.keys(overrides)) {
    if (Object.hasOwn(profile.locked, key)) throw new Error(`Cannot override locked profile value ${key}`);
  }
  for (const image of profile.images) {
    if (image.availability !== "verified") throw new Error(`Profile image ${image.availability}: ${image.path}. Relink by its recorded SHA-256.`);
  }
  const { id, revision, name, style, locked, preferences, components, directionPreset, exclusions } = profile;
  const snapshot = { id, revision, name, style, locked, preferences: { ...preferences, ...overrides }, components, directionPreset, exclusions };
  return {
    snapshot: { ...snapshot, sha256: hashRecord({ ...snapshot, images: profile.images.map((image) => image.sha256) }) },
    inputs: profile.images.map(({ path, permission }, index) => ({
      id: `profile-style-${index + 1}`, path, roles: ["style"] as ["style"],
      allowedUse: "Style analysis", linked: permission === "link",
    })),
  };
}

export async function exportProfile(profileId: string, file: string, revision?: number) {
  const { images, ...profile } = await getProfile(profileId, revision);
  if (await exists(file)) throw new Error(`Output exists: ${file}`);
  await writeJson(file, { version: 1, ...profile, images: images.map(({ sha256 }) => ({ sha256 })) });
  return { file, referenceImages: "hashes only" };
}

export function bindProfileTransfer(raw: unknown, rawBindings: unknown): ProfileInput {
  const { version: _version, id: _id, revision: _revision, savedAt: _saved, images, ...profile } = profileTransferSchema.parse(raw);
  const bindings = profileBindingsSchema.parse(rawBindings);
  if (images.length !== bindings.length) throw new Error("Provide one local image binding per exported image, in the same order.");
  return {
    ...profile,
    images: bindings.map((binding, index) => {
      const { sha256 } = images[index];
      if (binding.sha256 && binding.sha256 !== sha256) throw new Error(`Profile image binding ${index + 1} has the wrong export hash`);
      return { ...binding, sha256 };
    }),
  };
}

export async function deleteProfile(profileId: string) {
  const dir = directory(profileId);
  const tombstone = `${dir}.deleted-${randomUUID()}`;
  await withLock(mutex(profileId), async () => {
    await getProfile(profileId);
    await rename(dir, tombstone);
    await rm(tombstone, { recursive: true, force: true });
  });
  return { id: profileId, deleted: true, existingJobSnapshots: "retained" };
}
