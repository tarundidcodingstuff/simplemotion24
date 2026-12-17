# Creative workflow

Use `node "<run.cjs beside the loaded SKILL.md>" ...` from the creative project, or add `--root "<project>"`. On a project-local install this is `node .agents/skills/simplemotion24/run.cjs` for Codex or `node .claude/skills/simplemotion24/run.cjs` for Claude Code. The launcher and its `--help` give the command interface. Write JSON input files in UTF-8.

1. `job init ID brief.json`

   ```json
   {"purpose":"A short brief","copy":"Exact words if required","inputs":[{"id":"style-a","path":"ref.png","roles":["style"]}]}
   ```

   Roles are `style`, `subject` and `asset`, with multiple allowed per input. The result lists previews needing observations. Inspect distinct references, including small details when relevant. If you have already viewed the original, use those observations. `job refs ID` shows existing observations and paths. You can use `"profile":{"id":"saved-look"}` as image-backed style. For a fresh take, develop new scene code using the agreed style.

2. `job draft ID direction.json`

   ```json
   {"summary":"Original composition or shots","referenceMap":{"style-a":"How this reference informs the look"},"observations":[{"id":"style-a","observation":{"palette":"Describe visible colors","shape":"Describe visible forms"}}],"outputs":[{"id":"still","format":"png","width":1200,"height":800}]}
   ```

   Include new observations only. Describe reference conflicts, exact content and any approvals still needed. Motion outputs also specify `fps` and total `frames`. GIF requires an explicit `loop` setting and timing expressible in whole centiseconds. Present the creative direction and keep the draft hash.

3. Run `job approve ID HASH 'user confirmation'` after explicit user approval. Create the work with any suitable renderer or custom code. Use `job import ID master.png` (or MP4, GIF, JPEG or WebP) to verify and stage one finished file as-is. Use `job render ID --source art.mjs` when you want the supplied renderer to run one self-contained module. See [rendering](rendering.md) for multiple outputs, encoding requirements, or optional engines. Choose proofs or experiments according to visual risk.

4. Inspect the encoded media at the returned paths. Use your preferred view or playback tool; `job inspect ID` can sample frames. Check whether the defining visual idea reads clearly and whether exact content survived the encode. Use `job review ID --revise 'Observed issue'` to record a change, or `job review ID --pass 'What you inspected and found' --deliver` after review. Return the verified local file paths.

Set `"mode":"economy"` for targeted proofs, `"balanced"` for the default, or `"review-intensive"` for additional comparison frames. Each retains full approval, delivery settings and technical checks.

Use [operations](operations.md) for revisions, resume, bundles and usage reporting.
