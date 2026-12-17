import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInterface } from 'node:readline';

type ToolOptions = {
  signal: AbortSignal;
  input?: AsyncIterable<Buffer>;
  captureLimit?: number;
  onDiagnostic?: (line: string) => void;
};

export async function runTool(command: string, args: string[], options: ToolOptions) {
  const { signal, input, onDiagnostic, captureLimit = 1024 * 1024 } = options;
  signal.throwIfAborted();
  const process = spawn(command, args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true, signal });
  let spawnError: Error | undefined;
  process.on('error', (error) => { spawnError = error; });
  let writeError: unknown;
  const writer = input && pipeline(Readable.from(input), process.stdin!, { signal }).catch((error: unknown) => { writeError = error; });
  const chunks: Buffer[] = [];
  let captured = 0;
  process.stdout!.on('data', (data: Buffer) => {
    captured += data.length;
    if (captured <= captureLimit) chunks.push(data);
    else process.kill();
  });
  const tail: string[] = [];
  const diagnostics = createInterface({ input: process.stderr! });
  diagnostics.on('line', (line) => {
    onDiagnostic?.(line);
    if (!line.trim()) return;
    if (tail.length >= 20) tail.shift();
    tail.push(line.trimEnd());
  });
  const code = await new Promise<number | null>((resolve) => process.once('close', resolve));
  diagnostics.close();
  await writer;
  signal.throwIfAborted();
  if (spawnError) throw spawnError;
  if (captured > captureLimit) throw new Error(`Tool output exceeded ${captureLimit} bytes: ${command}`);
  if (code !== 0) throw new Error(`${command} exited with code ${code}.\n${tail.join('\n')}`);
  if (writeError) throw writeError;
  return Buffer.concat(chunks).toString('utf8');
}
