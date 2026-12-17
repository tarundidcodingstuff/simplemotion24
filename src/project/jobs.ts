import { randomUUID } from "node:crypto";
import { copyFile, link, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { setInterval } from "node:timers";
import {
  briefSchema, draftSchema, findingsSchema, id, observationsSchema, planSchema, unique, usageSchema,
  type Brief, type Direction, type Findings, type Output, type Plan, type Scene, type Usage,
} from "../contracts.js";
import { encodeAndVerify, validateMediaSettings, verifyMedia, verifyMediaWithTools } from "../export/index.js";
import { analysisKey, collectReferences, getObservation, referencePath, saveObservation, type Reference } from "../media/references.js";
import { renderFrames } from "../render/index.js";
import { dataHome, projectProfile } from "./profiles.js";
import {
  atomicWrite, cancelFile, currentOwner, diskFree, exists, fileHash, hashRecord, isMissing, readRecord, realWithin, within, withLock, writeRecord,
} from "./storage.js";

type ProfileSnapshot = Awaited<ReturnType<typeof projectProfile>>["snapshot"];
type Intake = {
  brief: Brief; references: Reference[]; profile?: ProfileSnapshot; hash: string;
  analysisAtIntake?: { images: number; duplicates: number; cached: number };
};
type Draft = { direction: Direction; hash: string; intakeHash: string; proposedAt: string };
type Approval = { hash: string; intakeHash: string; assets: Record<string, string>; profile?: string; text: string; confirmedAt: string };
export type MediaFile = { name: string; sha256: string; bytes: number; output: Output; checks: unknown; frameSignature: string; origin?: "imported"; cache: { hits: number; rendered: number; details?: unknown }; tools: Record<string, string> };
type RenderState = {
  plan: Plan;
  approval: string;
  stage: "rendering" | "encoding" | "verifying" | "technical-pass" | "cancelled" | "failed";
  lastCompleted: "approved" | "frames" | "encoded-and-decoded";
  files: MediaFile[];
  key: string;
  activeOutput?: string;
  elapsedMs?: number;
  error?: string;
};
type Progress = { candidate: string; output: string; scene: string; frame: number; completed: number; total: number };
export type Receipt = {
  jobId: string;
  revision: string;
  approval: string;
  candidate: string;
  deliveredAt: string;
  elapsedMs: number;
  files: MediaFile[];
  visual: Findings;
  usage: Usage;
  sourceFiles: string[];
};

const now = () => new Date().toISOString();
export const jobDir = (root: string, jobId: string) => join(root, ".simplemotion24", "jobs", id.parse(jobId));
export const exportsDir = (root: string, jobId: string) => join(root, "exports", id.parse(jobId));
const cacheDir = () => join(dataHome(), "cache");
const renderFile = (job: string, proof = false) => join(job, proof ? "preview.json" : "render.json");
const progressFile = (job: string, proof = false) => join(job, proof ? "preview-progress.json" : "render-progress.json");
const candidateDir = (job: string, state: RenderState) => join(job, "candidates", state.key);
const unavailable: Usage = { coverage: "unavailable", source: "No attributable measurement supplied by the host" };

async function intake(job: string) {
  const record = await readRecord<Omit<Intake, "references"> & { refsFile: string }>(join(job, "brief.json"));
  if (!record) throw new Error(`Unknown job: ${job}`);
  const { refsFile, ...brief } = record;
  const references = await readRecord<Reference[]>(within(job, refsFile));
  if (!references) throw new Error("Job reference record is missing");
  return { ...brief, references };
}

export async function saveBrief(root: string, jobId: string, raw: unknown, revise = false) {
  const job = jobDir(root, jobId);
  const brief = raw === undefined && revise ? undefined : briefSchema.parse(raw);
  return withLock(job, async () => {
    const initialized = await exists(join(job, "brief.json"));
    if (revise !== initialized) throw new Error(initialized ? "Job already exists. Use job revise." : "Initialize this job first.");
    if (!brief) {
      const current = (await readRecord<Omit<Intake, "references"> & { refsFile: string }>(join(job, "brief.json")))!;
      const hash = hashRecord([current.hash, randomUUID()]);
      await writeRecord(join(job, "brief.json"), { ...current, hash });
      return { jobId, hash, next: "draft the revised direction" };
    }
    const profile = brief.profile ? await projectProfile(brief.profile) : undefined;
    const inputs = [...brief.inputs, ...(profile?.inputs ?? [])];
    unique(inputs.map(({ id }) => id), "reference ID");
    const references = await collectReferences(job, root, inputs, cacheDir());
    const analyzed = new Set<string>();
    const newImages = [];
    let cached = 0;
    let duplicates = 0;
    for (const ref of references) {
      if (!ref.image) continue;
      const key = analysisKey(ref);
      if (analyzed.has(key)) { duplicates++; continue; }
      analyzed.add(key);
      if (await getObservation(cacheDir(), ref)) cached++;
      else newImages.push({ id: ref.id, roles: ref.roles, file: ref.preview });
    }
    const analysisAtIntake = { images: analyzed.size, duplicates, cached };
    const selection = profile?.snapshot;
    const hash = hashRecord({
      brief: { purpose: brief.purpose, copy: brief.copy, mode: brief.mode, constraints: brief.constraints },
      profile: selection?.sha256,
      references: references.map(({ id, sha256, roles, allowedUse }) => ({ id, sha256, roles, allowedUse })),
    });
    const refsFile = `input-history/${hash}/references.json`;
    await writeRecord(within(job, refsFile), references);
    await writeRecord(join(job, "brief.json"), { brief, profile: selection, hash, refsFile, analysisAtIntake });
    return { jobId, hash, mode: brief.mode, references: references.length, analysisAtIntake, newImages, ...(selection ? { profile: selection } : {}) };
  });
}

export async function listJobs(root: string) {
  const jobs = join(root, ".simplemotion24", "jobs");
  const entries = await readdir(jobs, { withFileTypes: true }).catch((error) => {
    if (isMissing(error)) return [];
    throw error;
  });
  const result = [];
  for (const entry of entries) {
    if (entry.isDirectory() && id.safeParse(entry.name).success && await exists(join(jobs, entry.name, "brief.json"))) {
      result.push(await status(root, entry.name));
    }
  }
  return result;
}

export async function references(root: string, jobId: string) {
  const job = jobDir(root, jobId);
  const state = await intake(job);
  const prior = new Map<string, string>();
  const result = [];
  for (const ref of state.references) {
    const key = analysisKey(ref);
    const duplicateOf = prior.get(key);
    if (duplicateOf) {
      result.push({ id: ref.id, sha256: ref.sha256, roles: ref.roles, allowedUse: ref.allowedUse, duplicateOf });
      continue;
    }
    prior.set(key, ref.id);
    const observed = ref.image ? await getObservation(cacheDir(), ref) : undefined;
    result.push({ ...ref, file: referencePath(job, ref), observation: observed, analysis: ref.image ? observed ? "cached" : "needed" : "non-image asset" });
  }
  const { inputs: _paths, ...summary } = state.brief;
  return { brief: summary, profile: state.profile, references: result };
}

export async function referenceById(root: string, jobId: string, refId: string) {
  const job = jobDir(root, jobId);
  const { references } = await intake(job);
  const ref = references.find(({ id }) => id === refId);
  if (!ref) throw new Error(`Unknown reference ${refId}`);
  return { job, ref, cache: cacheDir() };
}

function observationTasks(references: Reference[], entries: ReturnType<typeof observationsSchema.parse>) {
  const tasks = entries.map(({ id, observation }) => {
    const ref = references.find((entry) => entry.id === id);
    if (!ref?.image) throw new Error(`No image reference named ${id}`);
    return { ref, observation };
  });
  unique(tasks.map(({ ref }) => analysisKey(ref)), "analysis for identical bytes and roles");
  return tasks;
}

export async function analyze(root: string, jobId: string, raw: unknown) {
  const job = jobDir(root, jobId);
  const entries = observationsSchema.parse(raw);
  return withLock(job, async () => {
    const { references } = await intake(job);
    const tasks = observationTasks(references, entries);
    for (const { ref, observation } of tasks) await saveObservation(cacheDir(), ref, observation);
    return { observationsSaved: tasks.length };
  });
}

async function assertReferenceIntegrity(job: string, references: Reference[]) {
  for (const ref of references) {
    const path = referencePath(job, ref);
    const actual = await fileHash(path).catch((cause) => { throw new Error(`Reference ${ref.id} is unavailable: ${path}`, { cause }); });
    if (actual !== ref.sha256) throw new Error(`Reference ${ref.id} changed. Revise this brief and approve a new direction.`);
  }
}

export async function draft(root: string, jobId: string, raw: unknown) {
  const job = jobDir(root, jobId);
  const { observations, ...direction } = draftSchema.parse(raw);
  unique(direction.outputs.map((output) => output.id), "output ID");
  direction.outputs.forEach(validateMediaSettings);
  return withLock(job, async () => {
    const state = await intake(job);
    await assertReferenceIntegrity(job, state.references);
    const tasks = observationTasks(state.references, observations ?? []);
    const inline = new Set(tasks.map(({ ref }) => analysisKey(ref)));
    for (const ref of state.references) {
      if (!Object.hasOwn(direction.referenceMap, ref.id)) throw new Error(`Direction needs a reference-map entry for ${ref.id}`);
      if (ref.image && !inline.has(analysisKey(ref)) && !(await getObservation(cacheDir(), ref))) {
        throw new Error(`Record observations for ${ref.id} before drafting or include them in the draft`);
      }
    }
    const refs = new Map(state.references.map((ref) => [ref.id, ref]));
    for (const refId of Object.keys(direction.referenceMap)) if (!refs.has(refId)) throw new Error(`Unknown reference in map: ${refId}`);
    for (const { audio } of direction.outputs) {
      if (audio && !refs.get(audio)?.roles.includes("asset")) throw new Error(`Audio must name an approved asset reference: ${audio}`);
    }
    for (const { ref, observation } of tasks) await saveObservation(cacheDir(), ref, observation);
    const hash = hashRecord({ direction, intake: state.hash });
    const record = { direction, intakeHash: state.hash, hash, proposedAt: now() };
    await writeRecord(join(job, "directions", `${hash}.json`), record);
    await writeRecord(join(job, "direction.json"), record);
    return { hash, direction, next: "awaiting explicit approval" };
  });
}

export async function approve(root: string, jobId: string, hash: string, text: string) {
  const job = jobDir(root, jobId);
  if (!text.trim()) throw new Error("Record the user's explicit confirmation");
  return withLock(job, async () => {
    const state = await intake(job);
    const draft = await readRecord<Draft>(join(job, "direction.json"));
    if (!draft || draft.hash !== hash || draft.intakeHash !== state.hash) {
      throw new Error("Approval must name the current direction hash for the current inputs");
    }
    await assertReferenceIntegrity(job, state.references);
    const approval: Approval = {
      hash: draft.hash, intakeHash: state.hash, assets: Object.fromEntries(state.references.map((ref) => [ref.id, ref.sha256])),
      profile: state.profile?.sha256, text, confirmedAt: now(),
    };
    await writeRecord(join(job, "approval.json"), approval);
    return { approved: approval.hash, confirmedAt: approval.confirmedAt };
  });
}

async function approved(job: string) {
  const state = await intake(job);
  const draft = await readRecord<Draft>(join(job, "direction.json"));
  const approval = await readRecord<Approval>(join(job, "approval.json"));
  if (!draft || !approval || draft.intakeHash !== state.hash || state.hash !== approval.intakeHash ||
    approval.hash !== draft.hash || draft.hash !== hashRecord({ direction: draft.direction, intake: state.hash })) {
    throw new Error("The current direction needs explicit approval");
  }
  if (approval.profile !== state.profile?.sha256 ||
    state.references.some((ref) => approval.assets[ref.id] !== ref.sha256)) throw new Error("Approved input hashes no longer match the project");
  await assertReferenceIntegrity(job, state.references);
  return { state, draft, approval };
}

function fingerprints(state: Intake, direction: Direction) {
  const individual = {
    copy: hashRecord(state.brief.copy),
    profile: hashRecord(state.profile),
    ...Object.fromEntries(state.references.map((ref) => [`reference:${ref.id}`, ref.sha256])),
    ...Object.fromEntries(Object.entries(direction.decisions).map(([key, value]) => [`direction:${key}`, hashRecord(value)])),
  };
  const { outputs: _ignoreEncoding, ...design } = direction;
  return { ...individual, all: hashRecord({ intake: state.hash, design }) };
}

async function sourceSnapshot(sourceRoot: string, outputs: Plan["outputs"], signal: AbortSignal) {
  const files = new Set<string>();
  for (const item of outputs) {
    if ("media" in item) {
      files.add(item.media);
      for (const dependency of item.dependencies ?? []) files.add(dependency);
      continue;
    }
    for (const scene of item.scenes) {
      for (const dependency of scene.dependencies ?? []) files.add(dependency);
      if (scene.engine !== "frames") files.add(scene.source);
      else for (let frame = 0; frame < scene.frames; frame++) {
        files.add(`${scene.source}/${String(frame).padStart(6, "0")}.png`);
      }
    }
  }
  const hashes: Record<string, string> = Object.create(null);
  for (const name of [...files].sort()) {
    signal.throwIfAborted();
    hashes[name] = await fileHash(await realWithin(sourceRoot, name));
  }
  return hashes;
}

function proofOutput(output: Output, scenes: Scene[]): Output {
  const scale = Math.min(1, 640 / Math.max(output.width, output.height));
  const align = output.format === "mp4" ? 2 : 1;
  const dimension = (value: number) => Math.max(align, Math.round(value * scale / align) * align);
  return { ...output, audio: undefined, width: dimension(output.width), height: dimension(output.height),
    frames: output.fps ? scenes.reduce((sum, scene) => sum + scene.frames, 0) : undefined };
}

function attachAudio(job: string, output: Output, refs: Reference[]) {
  const ref = refs.find(({ id }) => id === output.audio);
  if (!ref) throw new Error(`Audio reference is missing: ${output.audio}`);
  return referencePath(job, ref);
}

function singleSourcePlan(outputs: Output[], source: string): Plan {
  if (outputs.length !== 1) throw new Error("A single source needs exactly one approved output. Supply a render plan for multiple deliverables.");
  const output = outputs[0];
  const extension = extname(source).toLowerCase();
  if (![".mjs", ".js", ".html", ".htm"].includes(extension)) {
    throw new Error("Use a local .mjs/.js module or an HTML browser scene. Supply a plan for imported frames or declared dependencies.");
  }
  return { sourceRoot: ".", outputs: [{ outputId: output.id, scenes: [{
    id: output.id, frames: output.frames ?? 1, source, engine: [".html", ".htm"].includes(extension) ? "browser" : "module",
  }] }] };
}

function singleMediaPlan(outputs: Output[], media: string): Plan {
  if (outputs.length !== 1) throw new Error("For multiple outputs, supply a plan mapping each outputId to its local media path.");
  return { sourceRoot: ".", outputs: [{ outputId: outputs[0].id, media }] };
}

async function importMedia(source: string, file: string, digest: string, output: Output, signal: AbortSignal): Promise<MediaFile> {
  const name = basename(file);
  const bytes = (await stat(source)).size;
  const temp = `${file}.${randomUUID()}.partial`;
  try {
    if (await diskFree(dirname(file)) < bytes) throw new Error("Insufficient free disk space to stage the imported media.");
    await copyFile(source, temp);
    if (await fileHash(temp) !== digest) throw new Error("Media changed while copying. Retry with a stable file.");
    const { checks, tools } = await verifyMediaWithTools(temp, output, signal);
    signal.throwIfAborted();
    if (await exists(file) && await fileHash(file) !== digest) await rm(file);
    if (!await exists(file)) await link(temp, file);
    return { name, output, sha256: digest, bytes, checks, tools, origin: "imported",
      frameSignature: hashRecord(["imported", digest]), cache: { hits: 0, rendered: 0 } };
  } finally {
    await rm(temp, { force: true });
  }
}

export async function runProduction(root: string, jobId: string, raw: unknown, preview = false, source?: string, media?: string) {
  const job = jobDir(root, jobId);
  return withLock(job, async (owner) => {
    const { state, draft, approval } = await approved(job);
    const prior = await readRecord<RenderState>(renderFile(job, preview));
    if (!source && !media && raw === undefined && prior?.approval !== approval.hash) throw new Error("No saved plan for this approval. Supply a current render plan.");
    const plan = media ? singleMediaPlan(draft.direction.outputs, media) :
      source ? singleSourcePlan(draft.direction.outputs, source) : planSchema.parse(raw ?? prior?.plan);
    const approvedOutputs = new Map(draft.direction.outputs.map((output) => [output.id, output]));
    unique(plan.outputs.map(({ outputId }) => outputId), "output plan");
    if (!preview && plan.outputs.length !== approvedOutputs.size) throw new Error("Master plan must cover every approved output");
    const sourceRoot = await realWithin(root, plan.sourceRoot);
    const renderOutputs = plan.outputs.map((item) => {
      let output = approvedOutputs.get(item.outputId);
      if (!output) throw new Error(`Unapproved output ${item.outputId}`);
      if ("media" in item) {
        if (preview) throw new Error("Import the finished file for full technical validation, then inspect the candidate.");
        if (output.audio || output.encoding?.quality !== undefined || output.encoding?.crf !== undefined) {
          throw new Error(`Use a render plan for ${output.id} to apply its approved audio asset or explicit encoding setting.`);
        }
        return output;
      }
      for (const setting of ["crf", "quality"] as const) {
        if (item.encoding?.[setting] !== undefined && output.encoding?.[setting] !== undefined &&
          item.encoding[setting] !== output.encoding[setting]) {
          throw new Error(`Output ${item.outputId} changes approved ${setting}. Draft and approve the new encoding setting.`);
        }
      }
      if (preview) output = proofOutput(output, item.scenes);
      const settings = { ...output, encoding: { ...output.encoding, ...item.encoding } };
      validateMediaSettings(settings);
      return settings;
    });
    const started = performance.now();
    const controller = new AbortController();
    const signal = controller.signal;
    const stop = () => controller.abort(new Error("Render cancelled. Resume from the saved plan."));
    let polling = false;
    const timer = setInterval(() => {
      if (polling || signal.aborted) return;
      polling = true;
      void exists(cancelFile(job, owner.token)).then((found) => { if (found) stop(); })
        .catch((error) => controller.abort(error)).finally(() => { polling = false; });
    }, 200);
    timer.unref();
    process.once("SIGINT", stop);
    const keySeed = { preview, approval: approval.hash, plan };
    const resume: RenderState = {
      plan, approval: approval.hash, stage: "rendering", lastCompleted: "approved", files: [], key: hashRecord(keySeed),
    };
    const save = () => writeRecord(renderFile(job, preview), resume);
    try {
      await save();
      const sources = await sourceSnapshot(sourceRoot, plan.outputs, signal);
      resume.key = hashRecord({ ...keySeed, sources });
      const dir = candidateDir(job, resume);
      await mkdir(dir, { recursive: true });
      await save();
      const keys = fingerprints(state, draft.direction);
      for (const [index, item] of plan.outputs.entries()) {
        signal.throwIfAborted();
        const output = renderOutputs[index];
        resume.activeOutput = output.id;
        const name = `${output.id}.${output.format === "jpeg" ? "jpg" : output.format}`;
        const file = join(dir, name);
        if ("media" in item) {
          resume.stage = "verifying";
          await save();
          const record = await importMedia(await realWithin(sourceRoot, item.media), file, sources[item.media], output, signal);
          await writeRecord(join(dir, `${name}.verified.json`), record);
          resume.files.push(record);
          continue;
        }
        resume.stage = "rendering";
        await save();
        const scenes = item.scenes.map((scene) => ({ ...scene, inputKeys: scene.inputKeys ?? ["all"] }));
        const progress = progressFile(job, preview);
        await rm(progress, { force: true });
        let lastUpdate = 0;
        let write: Promise<void> | undefined;
        let progressError: unknown;
        let cache: Awaited<ReturnType<typeof renderFrames>>;
        try {
          cache = await renderFrames({
            root: sourceRoot, cache: join(job, "frames"), output, scenes, fingerprints: keys, signal,
            importedMaster: preview ? approvedOutputs.get(item.outputId) : undefined,
            onProgress: ({ scene, frame, completed, total }) => {
              if (write || progressError || performance.now() - lastUpdate < 400) return;
              lastUpdate = performance.now();
              const update: Progress = { candidate: resume.key, output: output.id, scene, frame, completed, total };
              write = writeRecord(progress, update).catch((error) => { progressError = error; })
                .finally(() => { write = undefined; });
            },
          });
        } finally {
          await write;
        }
        if (progressError) throw progressError;
        resume.stage = "encoding";
        resume.lastCompleted = "frames";
        await save();
        const encoded = output.audio ? { ...output, audio: relative(job, attachAudio(job, output, state.references)) } : output;
        let report;
        const frameSignature = hashRecord(cache.frameDigests);
        const priorFile = await readRecord<MediaFile>(join(dir, `${name}.verified.json`));
        if (priorFile?.frameSignature === frameSignature && await exists(file) && await fileHash(file) === priorFile.sha256) {
          report = { checks: await verifyMedia(file, output, signal), tools: priorFile.tools };
        } else {
          await rm(file, { force: true });
          report = await encodeAndVerify({ frames: cache.frames, output: encoded, file, root: output.audio ? job : sourceRoot, signal });
        }
        const record = { name, output, ...report, frameSignature, sha256: await fileHash(file), bytes: (await stat(file)).size,
          cache: { hits: cache.hits, rendered: cache.rendered, details: cache.details } };
        await writeRecord(join(dir, `${name}.verified.json`), record);
        resume.files.push(record);
        await save();
      }
      if (hashRecord(await sourceSnapshot(sourceRoot, plan.outputs, signal)) !== hashRecord(sources)) {
        throw new Error("Render sources changed during capture. Resume using a stable scene bundle.");
      }
      await assertReferenceIntegrity(job, state.references);
      signal.throwIfAborted();
      resume.stage = "technical-pass";
      resume.lastCompleted = "encoded-and-decoded";
      resume.elapsedMs = Math.round(performance.now() - started);
      resume.activeOutput = undefined;
      await writeRecord(join(dir, "checks.json"), { files: resume.files, sourceHashes: sources });
      await save();
      return { proof: preview, key: resume.key, technical: "pass", visual: "pending", elapsedMs: resume.elapsedMs,
        files: resume.files.map((file) => ({ ...file, path: join(dir, file.name) })) };
    } catch (error) {
      resume.stage = signal.aborted ? "cancelled" : "failed";
      resume.error = (error as Error).message;
      resume.elapsedMs = Math.round(performance.now() - started);
      await save();
      throw error;
    } finally {
      clearInterval(timer);
      process.removeListener("SIGINT", stop);
    }
  });
}

export async function candidate(root: string, jobId: string, proof = false) {
  const job = jobDir(root, jobId);
  const { approval, state: intakeState } = await approved(job);
  const state = await readRecord<RenderState>(renderFile(job, proof));
  if (!state || state.stage !== "technical-pass" || state.approval !== approval.hash) {
    throw new Error("Render and technically verify the current candidate first");
  }
  const dir = candidateDir(job, state);
  for (const file of state.files) {
    if (await fileHash(join(dir, file.name)) !== file.sha256) throw new Error(`Candidate changed: ${file.name}. Render again.`);
  }
  return { job, state, dir, approval, mode: intakeState.brief.mode };
}

export async function review(root: string, jobId: string, raw: unknown) {
  const findings = findingsSchema.parse(raw);
  return withLock(jobDir(root, jobId), async () => {
    const { state, dir } = await candidate(root, jobId);
    const media = state.files.map(({ sha256 }) => sha256);
    await writeRecord(join(dir, "review.json"), { media, findings, reviewedAt: now() });
    return { candidate: state.key, visual: findings.result };
  });
}

export async function requestCancel(root: string, jobId: string) {
  const job = jobDir(root, jobId);
  await intake(job);
  const owner = await currentOwner(job);
  if (!owner) return { requested: false, reason: "No active job process" };
  await atomicWrite(cancelFile(job, owner.token), now());
  return { requested: true, process: owner.pid };
}

export async function usage(root: string, jobId: string, raw?: unknown) {
  const job = jobDir(root, jobId);
  await intake(job);
  const file = join(job, "usage.json");
  if (raw === undefined) return (await readRecord<Usage>(file)) ?? unavailable;
  const measurement = usageSchema.parse(raw);
  return withLock(job, async () => {
    await writeRecord(file, measurement);
    return measurement;
  });
}

export async function usageReport(root: string, jobId: string) {
  const job = jobDir(root, jobId);
  const { analysisAtIntake } = await intake(job);
  const render = await readRecord<RenderState>(renderFile(job));
  return {
    ...await usage(root, jobId), analysisAtIntake,
    lastRender: render ? { stage: render.stage, elapsedMs: render.elapsedMs,
      outputs: render.files.map(({ name, cache, tools, bytes }) => ({ name, cache, tools, bytes })) } : undefined,
  };
}

export async function status(root: string, jobId: string) {
  const job = jobDir(root, jobId);
  const state = await intake(job);
  const [draft, approval, render, proof, owner, renderProgress, proofProgress] = await Promise.all([
    readRecord<Draft>(join(job, "direction.json")), readRecord<Approval>(join(job, "approval.json")),
    readRecord<RenderState>(renderFile(job)), readRecord<RenderState>(renderFile(job, true)), currentOwner(job),
    readRecord<Progress>(progressFile(job)), readRecord<Progress>(progressFile(job, true)),
  ]);
  const currentApproval = draft?.hash === approval?.hash && approval?.intakeHash === state.hash && approval;
  const validRender = currentApproval && render?.approval === approval?.hash ? render : undefined;
  const validProof = currentApproval && proof?.approval === approval?.hash ? proof : undefined;
  const active = validRender?.stage === "rendering" ? validRender : validProof?.stage === "rendering" ? validProof : undefined;
  const progress = active === validRender ? renderProgress : proofProgress;
  const revisions = await listRevisions(root, jobId);
  const latest = revisions.at(-1);
  const published = latest ? (await delivery(root, jobId, latest)).receipt : undefined;
  const isDelivered = validRender?.stage === "technical-pass" && published?.candidate === validRender.key &&
    published.files.every((file, index) => file.sha256 === validRender.files[index]?.sha256);
  const currentReview = validRender?.stage === "technical-pass"
    ? await readRecord<{ media: string[]; findings: Findings }>(join(candidateDir(job, validRender), "review.json"))
    : undefined;
  const visual = currentReview && hashRecord(currentReview.media) === hashRecord(validRender?.files.map(({ sha256 }) => sha256))
    ? currentReview.findings.result : "pending";
  const interrupted = !owner && (validRender?.stage === "rendering" || validRender?.stage === "encoding" || validRender?.stage === "verifying");
  return { jobId, mode: state.brief.mode, active: !!owner, approvals: currentApproval ? "approved" : "pending",
    direction: draft?.intakeHash === state.hash ? draft?.hash : undefined,
    stage: isDelivered ? "delivered" : interrupted ? "interrupted" :
      validRender?.stage ?? (currentApproval ? "approved" : draft?.intakeHash === state.hash ? "awaiting-approval" : "analysis"),
    lastCompleted: validRender?.lastCompleted, visual, proof: validProof?.stage, activeOutput: validRender?.activeOutput,
    progress: owner && progress?.candidate === active?.key && progress?.output === active?.activeOutput ? progress : undefined,
    error: validRender?.error, revisions };
}

async function listRevisions(root: string, jobId: string) {
  const entries = await readdir(exportsDir(root, jobId)).catch((error) => {
    if (isMissing(error)) return [];
    throw error;
  });
  return entries.filter((entry) => /^v\d{3,}$/.test(entry)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

export async function delivery(root: string, jobId: string, revision?: string) {
  const requested = revision ?? (await listRevisions(root, jobId)).at(-1);
  if (!requested || !/^v\d{3,}$/.test(requested)) throw new Error("No valid delivered revision found");
  const path = join(exportsDir(root, jobId), requested);
  const receipt = await readRecord<Receipt>(join(path, "receipt.json"));
  if (!receipt || receipt.revision !== requested) throw new Error(`Delivery receipt missing for ${requested}`);
  return { path, receipt };
}

export async function deliver(root: string, jobId: string) {
  const job = jobDir(root, jobId);
  return withLock(job, async () => {
    const { dir, state, approval } = await candidate(root, jobId);
    const reviewed = await readRecord<{ media: string[]; findings: Findings }>(join(dir, "review.json"));
    if (reviewed?.findings.result !== "pass" || hashRecord(reviewed.media) !== hashRecord(state.files.map(({ sha256 }) => sha256))) {
      throw new Error("Record passing visual findings for this exact candidate before publishing");
    }
    const records = (await listRevisions(root, jobId)).reverse();
    if (records[0]) {
      const previous = await delivery(root, jobId, records[0]);
      if (previous.receipt.candidate === state.key && previous.receipt.files.every((file, index) => file.sha256 === state.files[index]?.sha256)) {
        const integrity = await Promise.all(previous.receipt.files.map(async (file) =>
          file.sha256 === await fileHash(within(previous.path, file.name)).catch((error) => {
            if (isMissing(error)) return undefined;
            throw error;
          })));
        if (integrity.every(Boolean)) return { ...previous, reused: true };
      }
    }
    const next = Number(records[0]?.slice(1) ?? 0) + 1;
    const revision = `v${String(next).padStart(3, "0")}`;
    const final = join(exportsDir(root, jobId), revision);
    const staging = join(exportsDir(root, jobId), `.staging-${randomUUID()}`);
    await mkdir(staging, { recursive: true });
    try {
      if (await diskFree(staging) < state.files.reduce((sum, item) => sum + item.bytes, 0) + 1024 * 1024) {
        throw new Error("Insufficient free disk space to publish this revision. Free space and retry delivery.");
      }
      for (const file of state.files) {
        const target = join(staging, file.name);
        await copyFile(join(dir, file.name), target);
        if (await fileHash(target) !== file.sha256) throw new Error(`Export copy failed its checksum: ${file.name}`);
      }
      const verification = await readRecord<{ sourceHashes: Record<string, string> }>(join(dir, "checks.json"));
      if (!verification) throw new Error("Candidate verification record is missing");
      const receipt: Receipt = {
        jobId, revision, approval: approval.hash, candidate: state.key, deliveredAt: now(),
        elapsedMs: state.elapsedMs ?? 0, files: state.files, visual: reviewed.findings,
        usage: await usage(root, jobId), sourceFiles: Object.keys(verification.sourceHashes),
      };
      await writeRecord(join(staging, "receipt.json"), receipt);
      await writeRecord(join(dir, "delivery.json"), { revision, plan: state.plan, sourceHashes: verification.sourceHashes });
      await rename(staging, final);
      return { path: final, receipt };
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  });
}

export async function verifyDelivery(root: string, jobId: string, revision?: string) {
  const { path, receipt } = await delivery(root, jobId, revision);
  const signal = new AbortController().signal;
  const files = [];
  for (const file of receipt.files) {
    const absolute = within(path, file.name);
    if (file.sha256 !== await fileHash(absolute)) throw new Error(`Delivery checksum mismatch: ${absolute}`);
    files.push({ path: absolute, checks: await verifyMedia(absolute, file.output, signal) });
  }
  return { revision: receipt.revision, technical: "pass", visual: receipt.visual.result, files };
}
