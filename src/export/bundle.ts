import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, rm } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { Readable, Writable } from "node:stream";
import { ZipWriter, TextReader } from "@zip.js/zip.js";
import { z } from "zod";
import type { Plan } from "../contracts.js";
import { delivery, jobDir } from "../project/jobs.js";
import { fileHash, readRecord, realWithin, within } from "../project/storage.js";

const editableSchema = z.strictObject({
  files: z.array(z.string().min(1)).min(1),
  shareable: z.literal(true),
});

export async function bundle(root: string, jobId: string, revision?: string, editable?: unknown) {
  const { path, receipt } = await delivery(root, jobId, revision);
  const manifest = editable === undefined ? undefined : editableSchema.parse(editable);
  const kind = manifest ? "editable" : "media";
  const file = join(path, "..", `${receipt.revision}-${kind}.zip`);
  const temp = `${file}.${randomUUID()}.tmp`;
  const entries = [];
  let project: Plan | undefined;
  if (manifest) {
    const checks = within(jobDir(root, jobId), `candidates/${receipt.candidate}/delivery.json`);
    const record = await readRecord<{ plan: Plan; sourceHashes: Record<string, string> }>(checks);
    if (!record) throw new Error("The verified source manifest is unavailable");
    const source = await realWithin(root, record.plan.sourceRoot);
    const expected = Object.keys(record.sourceHashes).sort();
    if (JSON.stringify([...manifest.files].sort()) !== JSON.stringify(expected)) {
      throw new Error("Editable archive requires explicit sharing approval for every recorded source and dependency");
    }
    for (const name of expected) {
      const absolute = await realWithin(source, name);
      const local = relative(source, absolute).replaceAll("\\", "/");
      if (isAbsolute(local) || [...local.split("/"), ...relative(root, absolute).split(/[\\/]/)].some((part) =>
        [".simplemotion24", ".git", "node_modules"].includes(part) || part.startsWith(".env"))) {
        throw new Error(`Excluded private or machine-specific dependency: ${name}`);
      }
      if (record.sourceHashes[name] !== await fileHash(absolute)) throw new Error(`Source changed since delivery: ${name}`);
      entries.push({ name: `source/${name.replaceAll("\\", "/")}`, absolute });
    }
    project = { ...record.plan, sourceRoot: "source" };
  } else {
    for (const item of receipt.files) {
      const absolute = within(path, item.name);
      if (item.sha256 !== await fileHash(absolute)) throw new Error(`Delivery checksum mismatch: ${item.name}`);
      entries.push({ name: item.name, absolute });
    }
  }
  const target = createWriteStream(temp, { flags: "wx" });
  const writer = new ZipWriter(Writable.toWeb(target), { useWebWorkers: false });
  try {
    for (const { name, absolute } of entries) {
      await writer.add(name, Readable.toWeb(createReadStream(absolute)) as ReadableStream<Uint8Array>, { level: 0 });
    }
    if (project) await writer.add("render-plan.json", new TextReader(`${JSON.stringify(project, null, 2)}\n`));
    else await writer.add("checksums.sha256", new TextReader(receipt.files.map((item) => `${item.sha256}  ${item.name}`).join("\n") + "\n"));
    await writer.close();
    await link(temp, file);
    return { file, revision: receipt.revision, files: entries.map(({ name }) => name) };
  } finally {
    if (!target.closed) {
      const closed = new Promise<void>((resolve) => target.once("close", resolve));
      target.destroy();
      await closed;
    }
    await rm(temp, { force: true });
  }
}
