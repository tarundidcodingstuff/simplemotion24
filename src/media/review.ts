import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { runTool } from "../export/process.js";
import { findMediaTool } from "../export/tools.js";
import { candidate } from "../project/jobs.js";
import type { Mode } from "../contracts.js";

type Frame = { file: string; label: string };
const xml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export async function inspectCandidate(root: string, jobId: string, proof = false) {
  const { dir, state, mode } = await candidate(root, jobId, proof);
  const destination = join(dir, "inspection");
  await mkdir(destination, { recursive: true });
  const files: Frame[] = [];
  const more = state.plan.outputs.some((item) => "scenes" in item && item.scenes.length > 1);
  let command: string | undefined;
  const signal = new AbortController().signal;
  for (const { name, output } of state.files) {
    const source = join(dir, name);
    if (!output.fps || !output.frames) {
      files.push({ file: source, label: output.id });
      continue;
    }
    command ??= (await findMediaTool("ffmpeg", signal)).command;
    const requested = state.plan.outputs.find(({ outputId }) => outputId === output.id);
    const shots = requested && "scenes" in requested ? requested.scenes.map(({ frames }) => frames) : [output.frames];
    const samples = inspectionFrames(shots, mode);
    for (let start = 0; start < samples.length; start += 100) {
      const selected = samples.slice(start, start + 100);
      const filter = selected.map((frame) => `eq(n\\,${frame})`).join("+");
      await runTool(command, [
        "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-threads", "2",
        "-i", source, "-frames:v", String(selected.length),
        "-vf", `select=${filter},scale=640:640:force_original_aspect_ratio=decrease`,
        "-fps_mode", "vfr", "-threads", "1", "-f", "image2", "-start_number", String(start + 1),
        join(destination, `${output.id}-%06d.png`),
      ], { signal });
      for (const [offset, frame] of selected.entries()) {
        const file = join(destination, `${output.id}-${String(start + offset + 1).padStart(6, "0")}.png`);
        files.push({ file, label: `${output.id} / ${(frame / output.fps).toFixed(3)}s` });
      }
    }
  }
  // Use paged sheets for long multi-shot jobs so inspection images stay small.
  const sheets: string[] = [];
  const tileWidth = 340;
  const tileHeight = 282;
  for (let start = 0; start < files.length; start += 12) {
    const items = files.slice(start, start + 12);
    const columns = Math.min(3, items.length);
    const layers: OverlayOptions[] = [];
    for (const [index, { file, label }] of items.entries()) {
      const left = index % columns * tileWidth;
      const top = Math.floor(index / columns) * tileHeight;
      const input = await sharp(file).resize(tileWidth - 12, 244, { fit: "contain", background: "#1d222b" }).png().toBuffer();
      const title = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${tileWidth}" height="31"><text x="12" y="21" font-family="sans-serif" font-size="15" fill="#ffffff">${xml(label)}</text></svg>`);
      layers.push({ input, left: left + 6, top: top + 5 }, { input: title, left, top: top + 249 });
    }
    const sheet = join(destination, `sheet-${sheets.length + 1}.png`);
    await sharp({
      create: { width: tileWidth * columns, height: tileHeight * Math.ceil(items.length / columns), channels: 3, background: "#1d222b" },
    }).composite(layers).png().toFile(sheet);
    sheets.push(sheet);
  }
  return { proof, mode, source: "encoded candidate", multiShot: !!more, sheets, frames: files,
    media: state.files.map(({ name }) => join(dir, name)) };
}

export function inspectionFrames(shots: number[], mode: Mode) {
  const positions = mode === "review-intensive" ? [0, .25, .5, .75, 1] : [0, .5, 1];
  const frames = new Set<number>();
  let start = 0;
  for (const length of shots) {
    for (const position of positions) frames.add(start + Math.min(length - 1, Math.floor(length * position)));
    start += length;
  }
  return [...frames];
}
