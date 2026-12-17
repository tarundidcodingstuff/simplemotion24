import { z } from "zod";

export const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "Use 1–63 lowercase letters, digits or hyphens")
  .refine((value) => !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(value), "Reserved Windows name");
const text = z.string().trim().min(1);
export const digest = z.string().regex(/^[a-f0-9]{64}$/, "Expected a SHA-256 hash");
const metadata = z.record(z.string(), z.json());
export const versions = z.int().positive();
const mode = z.enum(["economy", "balanced", "review-intensive"]);
export type Mode = z.infer<typeof mode>;
const role = z.enum(["style", "subject", "asset"]);
export const encoding = z.strictObject({
  crf: z.int().min(0).max(51).optional(),
  quality: z.int().min(1).max(100).optional(),
});

export const outputSchema = z.strictObject({
  id,
  format: z.enum(["mp4", "gif", "png", "jpeg", "webp"]),
  width: z.int().positive(),
  height: z.int().positive(),
  fps: z.number().positive().optional(),
  frames: z.int().positive().optional(),
  loop: z.boolean().optional(),
  audio: id.optional(),
  encoding: encoding.optional(),
}).superRefine((output, ctx) => {
  const { format, width, height, fps, frames, loop, audio } = output;
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  if (format === "mp4" || format === "gif") {
    if (fps === undefined || frames === undefined) issue("Motion output requires fps and an exact frame count");
    if (format === "mp4" && (width % 2 !== 0 || height % 2 !== 0)) issue("H.264 4:2:0 needs even approved dimensions");
    if (format === "gif" && (loop === undefined || (fps !== undefined && !Number.isInteger(100 / fps)))) {
      issue("GIF needs explicit loop behavior and a frame rate with a whole-centisecond delay");
    }
  } else if (fps !== undefined || (frames !== undefined && frames !== 1)) issue("A still has one frame and no frame rate");
  if (audio !== undefined && format !== "mp4") issue("Audio is supported for MP4");
  if (loop !== undefined && format !== "gif") issue("Loop metadata applies to GIF");
});
export type Output = z.infer<typeof outputSchema>;

const sceneSchema = z.strictObject({
  id,
  frames: z.int().positive(),
  source: text,
  dependencies: z.array(text).optional(),
  seed: z.int().optional(),
  engine: z.enum(["module", "browser", "frames"]).optional(),
  inputKeys: z.array(text).optional(),
});
export type Scene = z.infer<typeof sceneSchema>;

const sceneOutputSchema = z.strictObject({
  outputId: id,
  scenes: z.array(sceneSchema).min(1),
  encoding: encoding.optional(),
});
const mediaOutputSchema = z.strictObject({
  outputId: id,
  media: text,
  dependencies: z.array(text).optional(),
});
const renderPlanSchema = z.union([sceneOutputSchema, mediaOutputSchema]);
export type RenderPlan = z.infer<typeof renderPlanSchema>;
export const planSchema = z.strictObject({ sourceRoot: text.default("."), outputs: z.array(renderPlanSchema).min(1) });
export type Plan = z.infer<typeof planSchema>;

export const briefSchema = z.strictObject({
  purpose: text,
  copy: z.string().optional(),
  mode: mode.default("balanced"),
  constraints: z.array(text).default([]),
  inputs: z.array(z.strictObject({
    id,
    path: text,
    roles: z.array(role).min(1),
    allowedUse: text.optional(),
  })).default([]),
  profile: z.strictObject({
    id,
    revision: versions.optional(),
    overrides: metadata.optional(),
  }).optional(),
});
export type Brief = z.infer<typeof briefSchema>;

export const observationsSchema = z.array(z.strictObject({ id, observation: metadata.refine((value) => Object.keys(value).length > 0) }));
export const directionSchema = z.strictObject({
  summary: text,
  referenceMap: z.record(id, text),
  outputs: z.array(outputSchema).min(1),
  decisions: z.record(z.string().regex(/^[a-z0-9-]+$/), text).default({}),
});
export type Direction = z.infer<typeof directionSchema>;
export const draftSchema = directionSchema.extend({ observations: observationsSchema.optional() });
export const findingsSchema = z.strictObject({
  result: z.enum(["pass", "revise", "pending"]),
  reviewer: text,
  notes: text,
  samples: z.array(text).default([]),
  scores: z.record(z.string(), z.int().min(1).max(5)).optional(),
});
export type Findings = z.infer<typeof findingsSchema>;

export const usageSchema = z.strictObject({
  coverage: z.enum(["job-specific", "session-only", "partial", "unavailable"]),
  source: text,
  input: z.int().nonnegative().optional(),
  cachedInput: z.int().nonnegative().optional(),
  output: z.int().nonnegative().optional(),
  reasoning: z.int().nonnegative().optional(),
  notes: text.optional(),
}).refine((value) => {
  const hasTokens = [value.input, value.cachedInput, value.output, value.reasoning].some((field) => field !== undefined);
  return value.coverage === "unavailable" ? !hasTokens : hasTokens;
}, "Coverage must agree with the reported fields");
export type Usage = z.infer<typeof usageSchema>;

export const profileImageSchema = z.strictObject({
  path: text,
  permission: z.enum(["copy", "link"]),
  sha256: digest.optional(),
});
export const profileSchema = z.strictObject({
  name: text,
  style: metadata,
  images: z.array(profileImageSchema).min(1),
  locked: metadata.default({}),
  preferences: metadata.default({}),
  components: z.array(text).default([]),
  directionPreset: metadata.optional(),
  exclusions: z.array(text).default([]),
});
export type ProfileInput = z.infer<typeof profileSchema>;
export const profileTransferSchema = profileSchema.extend({
  version: z.literal(1), id, revision: versions, savedAt: text,
  images: z.array(z.strictObject({ sha256: digest })).min(1),
});
export const profileBindingsSchema = z.array(profileImageSchema).min(1);

export function unique(values: string[], label: string) {
  if (new Set(values).size !== values.length) throw new Error(`Duplicate ${label}`);
}
