#!/usr/bin/env node
import { resolve } from "node:path";
import { ZodError } from "zod";
import { hostCommand } from "./host/install.js";
import { bundle } from "./export/bundle.js";
import { cropReference } from "./media/references.js";
import { inspectCandidate } from "./media/review.js";
import {
  analyze, approve, deliver, draft, listJobs, referenceById, references, requestCancel, review,
  runProduction, saveBrief, status, usage, usageReport, verifyDelivery,
} from "./project/jobs.js";
import { bindProfileTransfer, deleteProfile, duplicateProfile, exportProfile, inspectProfile, listProfiles, saveProfile } from "./project/profiles.js";
import { readJson } from "./project/storage.js";

const help = `simplemotion24

  install | update | uninstall [--root DIR] [--user] [--host codex|claude|both]
  doctor
  job init ID brief.json               job revise ID [brief.json]
  job list
  job refs ID                          job crop ID REF LEFT TOP WIDTH HEIGHT
  job analyze ID observations.json     job draft ID direction.json
  job approve ID HASH CONFIRMATION     job preview ID plan.json
  job render ID plan.json              job render ID --source art.mjs
  job import ID master.png
  job resume ID [--proof]              job inspect ID [--proof]
  job review ID findings.json          job review ID --pass NOTES [--deliver]
  job review ID --revise NOTES
  job deliver ID                       job verify ID [REV]
  job status ID                        job cancel ID
  job usage ID [measurement.json]      job bundle ID [REV] [--editable share.json]
  profile list                         profile inspect ID [REV]
  profile save ID profile.json         profile duplicate ID NEWID
  profile save ID exported.json --images bindings.json
  profile export ID FILE [REV]         profile delete ID --confirm

Project commands accept --root DIR and --detail. Public creative commands are the two
installed host skills. JSON manifests are described in their references.
`;

function consume(args: string[], flag: string, withValue: true): string | undefined;
function consume(args: string[], flag: string, withValue?: false): boolean;
function consume(args: string[], flag: string, withValue = false) {
  const index = args.indexOf(flag);
  if (index === -1) return withValue ? undefined : false;
  const value = args[index + 1];
  if (withValue && (!value || value.startsWith("--"))) throw new Error(`${flag} requires a value`);
  args.splice(index, withValue ? 2 : 1);
  return withValue ? value : true;
}

function argsCount(args: string[], min: number, max = min) {
  if (args.length < min || args.length > max || args.some((arg) => arg.startsWith("--"))) throw new Error("Wrong arguments. See simplemotion24 --help.");
}

async function jobCommand(command: string, args: string[], root: string, detail: boolean) {
  const jobId = args[0];
  const json = (file: string) => readJson(resolve(root, file));
  switch (command) {
    case "list": argsCount(args, 0); return listJobs(root);
    case "init": argsCount(args, 2); return saveBrief(root, jobId, await json(args[1]));
    case "revise":
      argsCount(args, 1, 2); return saveBrief(root, jobId, args[1] ? await json(args[1]) : undefined, true);
    case "status": argsCount(args, 1); return status(root, jobId);
    case "refs": argsCount(args, 1); return references(root, jobId);
    case "crop": {
      argsCount(args, 6);
      const { job, ref, cache } = await referenceById(root, jobId, args[1]);
      return { file: await cropReference(job, ref, cache, [Number(args[2]), Number(args[3]), Number(args[4]), Number(args[5])]) };
    }
    case "analyze": argsCount(args, 2); return analyze(root, jobId, await json(args[1]));
    case "draft": {
      argsCount(args, 2);
      const { direction, ...result } = await draft(root, jobId, await json(args[1]));
      return detail ? { ...result, direction } : result;
    }
    case "approve": argsCount(args, 3); return approve(root, jobId, args[1], args[2]);
    case "import": {
      argsCount(args, 2);
      const result = await runProduction(root, jobId, undefined, false, undefined, args[1]);
      return detail ? result : productionSummary(result);
    }
    case "preview": case "render": {
      const source = consume(args, "--source", true);
      argsCount(args, source ? 1 : 2);
      const result = await runProduction(root, jobId, source ? undefined : await json(args[1]), command === "preview", source);
      return detail ? result : productionSummary(result);
    }
    case "resume": {
      const proof = consume(args, "--proof");
      argsCount(args, 1);
      const result = await runProduction(root, jobId, undefined, proof);
      return detail ? result : productionSummary(result);
    }
    case "cancel": argsCount(args, 1); return requestCancel(root, jobId);
    case "inspect": {
      const proof = consume(args, "--proof");
      argsCount(args, 1); return inspectCandidate(root, jobId, proof);
    }
    case "review": {
      const passNotes = consume(args, "--pass", true);
      const reviseNotes = consume(args, "--revise", true);
      const publish = consume(args, "--deliver");
      if (passNotes && reviseNotes) throw new Error("Choose one review result");
      if (reviseNotes && publish) throw new Error("A revision finding cannot be delivered");
      const notes = passNotes ?? reviseNotes;
      argsCount(args, notes ? 1 : 2);
      const result = await review(root, jobId, notes ? {
        result: passNotes ? "pass" : "revise", reviewer: "Host visual review", notes,
      } : await json(args[1]));
      if (!publish) return result;
      return deliverySummary(await deliver(root, jobId), detail);
    }
    case "deliver": argsCount(args, 1); return deliverySummary(await deliver(root, jobId), detail);
    case "verify": argsCount(args, 1, 2); return verifyDelivery(root, jobId, args[1]);
    case "usage":
      argsCount(args, 1, 2); return args[1] ? usage(root, jobId, await json(args[1])) : usageReport(root, jobId);
    case "bundle": {
      const manifest = consume(args, "--editable", true);
      argsCount(args, 1, 2); return bundle(root, jobId, args[1], manifest === undefined ? undefined : await json(manifest));
    }
    default: throw new Error("Unknown job operation. See simplemotion24 --help.");
  }
}

function productionSummary(result: Awaited<ReturnType<typeof runProduction>>) {
  return { ...result, files: result.files.map(({ name, path, output, checks, bytes, cache, origin }) => ({
    name, path, output, checks, bytes, origin, cache: { hits: cache.hits, rendered: cache.rendered },
  })) };
}

function deliverySummary(result: Awaited<ReturnType<typeof deliver>>, detail: boolean) {
  if (detail) return result;
  const { path, receipt, ...rest } = result;
  return { path, receiptPath: resolve(path, "receipt.json"), ...rest, receipt: {
    revision: receipt.revision, elapsedMs: receipt.elapsedMs, visual: { result: receipt.visual.result },
    usage: { coverage: receipt.usage.coverage }, files: receipt.files.map(({ name, output, bytes, sha256 }) => ({
      name, path: resolve(path, name), output, bytes, sha256,
    })),
  } };
}

async function profileCommand(command: string, args: string[], root: string) {
  const profileId = args[0];
  switch (command) {
    case "list": argsCount(args, 0); return listProfiles();
    case "inspect": argsCount(args, 1, 2); return inspectProfile(profileId, args[1] === undefined ? undefined : Number(args[1]));
    case "save": {
      const bindings = consume(args, "--images", true);
      argsCount(args, 2);
      const raw = await readJson(resolve(root, args[1]));
      return saveProfile(profileId, bindings ? bindProfileTransfer(raw, await readJson(resolve(root, bindings))) : raw, root);
    }
    case "duplicate": argsCount(args, 2); return duplicateProfile(profileId, args[1], root);
    case "export": argsCount(args, 2, 3); return exportProfile(profileId, resolve(root, args[1]), args[2] === undefined ? undefined : Number(args[2]));
    case "delete": {
      const confirmed = consume(args, "--confirm");
      argsCount(args, 1);
      if (!confirmed) throw new Error("Profile deletion requires explicit confirmation");
      return deleteProfile(profileId);
    }
    default: throw new Error("Unknown profile operation. See simplemotion24 --help.");
  }
}

async function main(argv: string[], detail: boolean) {
  const projectRoot = consume(argv, "--root", true);
  const [category, ...args] = argv;
  if (!category || category === "--help" || category === "-h") {
    process.stdout.write(help);
    return;
  }
  if (["install", "update", "uninstall", "doctor"].includes(category)) {
    return hostCommand(category, projectRoot ? [...args, "--root", projectRoot] : args);
  }
  const root = resolve(projectRoot ?? process.cwd());
  const command = args.shift() ?? "";
  if (category === "job") return jobCommand(command, args, root, detail);
  if (category === "profile") return profileCommand(command, args, root);
  throw new Error("Unknown command. See simplemotion24 --help.");
}

try {
  const args = process.argv.slice(2);
  const detail = consume(args, "--detail");
  const result = await main(args, detail);
  if (result !== undefined) process.stdout.write(`${JSON.stringify(result, null, detail ? 2 : undefined)}\n`);
} catch (error) {
  if (error instanceof ZodError) {
    for (const issue of error.issues.slice(0, 20)) process.stderr.write(`${issue.path.join(".") || "input"}: ${issue.message}\n`);
  } else {
    let cause: unknown = error;
    const messages = [];
    while (cause instanceof Error && messages.length < 4) {
      messages.push(cause.message);
      cause = cause.cause;
    }
    process.stderr.write(`${(messages.length ? messages.join("\n") : String(error)).split(/\r?\n/).slice(0, 20).join("\n")}\n`);
  }
  process.exitCode = 1;
}
