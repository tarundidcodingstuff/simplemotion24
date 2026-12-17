import { runTool } from './process.js';

type MediaTool = 'ffmpeg' | 'ffprobe';

export async function findMediaTool(tool: MediaTool, signal: AbortSignal) {
  const override = process.env[`SM24_${tool.toUpperCase()}`];
  const command = override || tool;
  try {
    const result = await runTool(command, ['-version'], { signal });
    return { command, version: result.split(/\r?\n/, 1)[0] };
  } catch (error) {
    signal.throwIfAborted();
    if (override) throw new Error(`Invalid SM24_${tool.toUpperCase()} path: ${command}`, { cause: error });
    throw new Error(`${tool} is required for motion export. Install a build with FFmpeg and ffprobe or set SM24_${tool.toUpperCase()} to the executable path.`, { cause: error });
  }
}

export async function mediaTools(signal: AbortSignal) {
  const [ffmpeg, ffprobe] = await Promise.all([findMediaTool('ffmpeg', signal), findMediaTool('ffprobe', signal)]);
  return { ffmpeg, ffprobe };
}
