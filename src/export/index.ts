import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import sharp from 'sharp';
import type { Output } from '../contracts.js';
import { sceneFile } from '../render/paths.js';
import { runTool } from './process.js';
import { mediaTools } from './tools.js';

type ExportRequest = { frames: string[]; output: Output; file: string; root: string; signal: AbortSignal };
type Tools = Awaited<ReturnType<typeof mediaTools>>;

function isMotion(output: Output) {
  return output.format === 'mp4' || output.format === 'gif';
}

export function validateMediaSettings(output: Output) {
  const { format, width, height, fps, frames, audio, encoding } = output;
  if (!['mp4', 'gif', 'png', 'jpeg', 'webp'].includes(format)) throw new Error(`Unsupported media format: ${format}`);
  if (![width, height].every((value) => Number.isSafeInteger(value) && value > 0)) throw new Error('Output dimensions must be positive integers.');
  if (isMotion(output) && (!Number.isFinite(fps) || fps! <= 0 || !Number.isSafeInteger(frames) || frames! < 1)) {
    throw new Error('Motion output requires a positive frame rate and frame count.');
  }
  if (format === 'mp4' && (width % 2 !== 0 || height % 2 !== 0)) {
    throw new Error('The H.264 yuv420p path needs even dimensions. Approve an even-sized canvas or choose a different output.');
  }
  if (format === 'gif' && (100 / fps! < 2 || !Number.isInteger(100 / fps!) || 100 / fps! > 65535)) {
    throw new Error('GIF requires an exact delay of 2 to 65,535 centiseconds per frame (for example 10, 20, 25, or 50 fps).');
  }
  if (audio && format !== 'mp4') throw new Error('Audio is supported for MP4 output.');
  if (encoding?.crf !== undefined && (!Number.isInteger(encoding.crf) || encoding.crf < 0 || encoding.crf > 51 || format !== 'mp4')) {
    throw new Error('CRF requires MP4 and an integer from 0 to 51.');
  }
  if (encoding?.quality !== undefined && (!Number.isInteger(encoding.quality) || encoding.quality < 1 || encoding.quality > 100 || !['jpeg', 'webp'].includes(format))) {
    throw new Error('Image quality requires JPEG or WebP and an integer from 1 to 100.');
  }
}

async function* frameBytes(frames: string[]) {
  for (const file of frames) {
    for await (const chunk of createReadStream(file)) yield chunk as Buffer;
  }
}

async function encodeMotion(request: ExportRequest, tools: Tools) {
  const { frames, output, file, root, signal } = request;
  const fps = output.fps!;
  const command = tools.ffmpeg.command;
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror', '-y', '-filter_threads', '2', '-filter_complex_threads', '2'];
  const input = ['-framerate', String(fps), '-f', 'image2pipe', '-c:v', 'png', '-i', 'pipe:0'];
  const options = { signal, input: frameBytes(frames) };
  if (output.format === 'mp4') {
    const color = [
      'format=gbrp',
      'zscale=primariesin=709:transferin=iec61966-2-1:matrixin=gbr:rangein=full:primaries=709:transfer=709:matrix=709:range=limited',
      'format=yuv420p',
    ].join(',');
    const audio = output.audio ? ['-i', await sceneFile(root, output.audio)] : [];
    const mux = audio.length
      ? ['-map', '0:v:0', '-map', '1:a:0', '-af', 'apad', '-c:a', 'aac', '-b:a', '192k', '-t', String(frames.length / fps)]
      : ['-map', '0:v:0', '-an'];
    await runTool(command, [
      ...args, ...input, ...audio, ...mux,
      '-vf', color, '-c:v', 'libx264', '-preset', 'fast', '-crf', String(output.encoding?.crf ?? 18),
      '-threads', '4', '-pix_fmt', 'yuv420p', '-color_range', 'tv', '-colorspace', 'bt709',
      '-color_trc', 'bt709', '-color_primaries', 'bt709', '-movflags', '+faststart', '-map_metadata', '-1', '-f', 'mp4', file,
    ], options);
    return;
  }
  const palette = join(dirname(file), `palette-${randomUUID()}.png`);
  try {
    await runTool(command, [
      ...args, ...input, '-vf', 'palettegen=stats_mode=full', '-frames:v', '1', '-threads', '1', '-f', 'image2', '-update', '1', palette,
    ], options);
    const delay = 100 / fps;
    await runTool(command, [
      ...args, ...input, '-i', palette, '-lavfi', '[0:v][1:v]paletteuse=dither=sierra2_4a',
      '-loop', output.loop === true ? '0' : '-1', '-final_delay', String(delay), '-an', '-f', 'gif', file,
    ], { signal, input: frameBytes(frames) });
  } finally {
    await rm(palette, { force: true });
  }
}

type Stream = {
  codec_name: string; codec_type: string; width: number; height: number; start_time?: string; duration?: string;
  pix_fmt?: string; color_space?: string; color_transfer?: string; color_primaries?: string; color_range?: string;
};

async function verifyMotion(file: string, output: Output, tools: Tools, signal: AbortSignal) {
  const streamText = await runTool(tools.ffprobe.command, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { signal });
  const { streams, format } = JSON.parse(streamText) as { streams: Stream[]; format: { format_name: string; tags?: { major_brand?: string } } };
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const fps = output.fps!;
  const frames = output.frames!;
  const duration = frames / fps;
  const observations: string[] = [];
  if (!video || video.width !== output.width || video.height !== output.height || streams.length !== (output.audio ? 2 : 1)) {
    throw new Error(`Unexpected stream layout or dimensions in ${basename(file)}`);
  }
  if (output.format === 'mp4') {
    if (!format.format_name.split(',').includes('mp4') || !format.tags?.major_brand || format.tags.major_brand === 'qt  ') {
      throw new Error(`Expected an MP4 container in ${basename(file)}`);
    }
    if (video.codec_name !== 'h264' || video.pix_fmt !== 'yuv420p' || video.color_range !== 'tv'
      || [video.color_primaries, video.color_space, video.color_transfer].some((value) => value !== 'bt709')) {
      throw new Error(`Expected H.264 yuv420p with limited-range BT.709 in ${basename(file)}`);
    }
    if (!Number.isFinite(Number(video.duration)) || Math.abs(Number(video.duration) - duration) > 1 / fps) {
      throw new Error(`Video duration is ${video.duration}s; expected ${duration}s in ${basename(file)}`);
    }
    if (output.audio && (!audio || audio.codec_name !== 'aac' || !Number.isFinite(Number(audio.duration)) || !Number.isFinite(Number(audio.start_time))
      || Math.abs(Number(audio.start_time)) > 1 / fps || Math.abs(Number(audio.duration) - duration) > Math.max(1 / fps, 0.05))) {
      throw new Error(`Audio starts or ends outside the allowed sync tolerance in ${basename(file)}`);
    }
  } else {
    const gif = await sharp(file, { animated: true, failOn: 'warning' }).metadata();
    const delay = 1000 / fps;
    if (video.codec_name !== 'gif' || gif.pages !== frames || gif.delay?.length !== frames || gif.delay.some((value) => value !== delay)) {
      throw new Error(`GIF must have ${frames} frames with exact ${delay} ms delays in ${basename(file)}`);
    }
    if ((gif.loop === 0) !== (output.loop === true)) throw new Error(`Unexpected GIF loop metadata in ${basename(file)}`);
  }
  const timing = await runTool(tools.ffprobe.command, [
    '-v', 'error', '-select_streams', 'v:0', '-show_frames',
    '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', file,
  ], { signal, captureLimit: Math.max(1024 * 1024, frames * 256) });
  const found = (JSON.parse(timing) as { frames: { best_effort_timestamp_time: string }[] }).frames;
  if (found.length !== frames) throw new Error(`${basename(file)} decoded ${found.length} frames; expected ${frames}.`);
  for (const [index, frame] of found.entries()) {
    const expected = index / fps;
    const timestamp = Number(frame.best_effort_timestamp_time);
    if (!Number.isFinite(timestamp) || Math.abs(timestamp - expected) > 0.0004) {
      throw new Error(`${basename(file)}, frame ${index}: timestamp ${timestamp}s, expected ${expected}s.`);
    }
  }
  let luma: number | undefined;
  let time = 0;
  await runTool(tools.ffmpeg.command, [
    '-hide_banner', '-nostats', '-nostdin', '-v', 'info', '-xerror', '-err_detect', 'explode', '-i', file,
    '-vf', 'blackdetect=d=0.1:pix_th=0.1,freezedetect=n=-60dB:d=0.5,signalstats,metadata=print:key=lavfi.signalstats.YAVG',
    '-map', '0:v:0', '-map', '0:a:0?', '-f', 'null', '-',
  ], {
    signal,
    onDiagnostic: (line) => {
      if (observations.length >= 20) return;
      if (/\b(?:black_start|freeze_start|freeze_end):/.test(line)) {
        observations.push(line.replace(/^.*?\]\s*/, ''));
      }
      const timestamp = /\bpts_time:([\d.]+)/.exec(line);
      if (timestamp) time = Number(timestamp[1]);
      const measurement = /\blavfi\.signalstats\.YAVG=([\d.]+)/.exec(line);
      if (measurement) {
        const next = Number(measurement[1]);
        if (luma !== undefined && Math.abs(next - luma) > 40) observations.push(`Luma changed by ${Math.round(next - luma)} levels at ${time}s; inspect the cut or transition.`);
        luma = next;
      }
    },
  });
  return {
    format: output.format, width: video.width, height: video.height, frames: found.length, fps,
    duration, decode: 'full', audio: audio?.codec_name ?? 'silent', observations,
    ...(output.format === 'gif' ? { loop: output.loop === true } : { color: 'BT.709 limited-range', codec: video.codec_name }),
  };
}

async function verifyStill(file: string, output: Output, signal: AbortSignal) {
  signal.throwIfAborted();
  const image = sharp(await readFile(file), { failOn: 'warning' });
  const info = await image.metadata();
  if (info.format !== output.format || info.width !== output.width || info.height !== output.height || (info.pages ?? 1) !== 1) {
    throw new Error(`Wrong image format, dimensions, or page count in ${basename(file)}`);
  }
  const statistics = await image.stats();
  signal.throwIfAborted();
  return {
    width: info.width, height: info.height, format: info.format, alpha: info.hasAlpha, decode: 'full',
    observations: statistics.channels.slice(0, 3).every((channel) => channel.min === channel.max) ? ['Uniform image. Inspect composition or intentional blank.'] : [],
  };
}

type MediaChecks = Awaited<ReturnType<typeof verifyMotion> | ReturnType<typeof verifyStill>>;

export async function verifyMediaWithTools(file: string, output: Output, signal: AbortSignal): Promise<{
  checks: MediaChecks;
  tools: Record<string, string>;
}> {
  validateMediaSettings(output);
  if (isMotion(output)) {
    const tools = await mediaTools(signal);
    return { checks: await verifyMotion(file, output, tools, signal),
      tools: { ffmpeg: tools.ffmpeg.version, ffprobe: tools.ffprobe.version } };
  }
  return { checks: await verifyStill(file, output, signal),
    tools: { sharp: sharp.versions.sharp, libvips: sharp.versions.vips } };
}

export async function verifyMedia(file: string, output: Output, signal: AbortSignal) {
  return (await verifyMediaWithTools(file, output, signal)).checks;
}

export async function encodeAndVerify(request: ExportRequest): Promise<{ checks: unknown; tools: Record<string, string> }> {
  const { file, frames, output, signal } = request;
  validateMediaSettings(output);
  if (frames.length !== (isMotion(output) ? output.frames : 1)) throw new Error('Encoder needs the exact approved number of frames.');
  const partial = join(dirname(file), `media-${randomUUID()}.partial`);
  try {
    signal.throwIfAborted();
    let checks;
    let tools: Record<string, string>;
    if (isMotion(output)) {
      const motionTools = await mediaTools(signal);
      await encodeMotion({ ...request, file: partial }, motionTools);
      checks = await verifyMotion(partial, output, motionTools, signal);
      tools = { ffmpeg: motionTools.ffmpeg.version, ffprobe: motionTools.ffprobe.version };
    } else {
      const image = sharp(frames[0], { failOn: 'warning' }).toColourspace('srgb');
      const quality = output.encoding?.quality ?? 92;
      if (output.format === 'png') image.png({ compressionLevel: 6 });
      if (output.format === 'jpeg') image.flatten({ background: '#ffffff' }).jpeg({ quality, chromaSubsampling: '4:4:4', mozjpeg: true });
      if (output.format === 'webp') image.webp({ quality, alphaQuality: 100 });
      await image.toFile(partial);
      checks = await verifyStill(partial, output, signal);
      tools = { sharp: sharp.versions.sharp, libvips: sharp.versions.vips };
    }
    signal.throwIfAborted();
    const { size } = await stat(partial);
    if (!size) throw new Error(`Empty export: ${basename(file)}`);
    await link(partial, file);
    return { checks: { ...checks, bytes: size }, tools };
  } finally {
    await rm(partial, { force: true });
  }
}
