# simplemotion24 — motion direction for Codex and Claude Code

**A user-assisted motion director for planning and producing videos, GIFs, and stills.** Describe what you want in plain language and attach visual references. Codex or Claude Code helps clarify important choices, proposes a shot-by-shot timeline, and waits for your approval before rendering.

You set the style, the story, and the delivery requirements. Review the proposed framing, camera moves, effects, and timing against your references. Revise any part of the direction before it becomes the production plan.

[Install from npm](#quick-start) · [Creative direction](#creative-direction) · [Shot timeline](#edit-and-approve-the-shot-timeline) · [Example brief](#example-brief) · [MIT license](LICENSE)

## What it helps you make

| Format | Use it for |
| --- | --- |
| MP4 and GIF | Product reveals, technical explainers, motion graphics, and loops |
| PNG, JPEG, and WebP | Illustrations, cards, product stills, and campaign artwork |
| Media and editable ZIPs | Deliver finished files or share approved project assets and source |

## Quick start

Install Node.js 22.12 or newer. Open a terminal in the folder where you want to create your media. The current public build is [`0.9.0-dev.2`](https://www.npmjs.com/package/simplemotion24/v/0.9.0-dev.2) on npm’s `preview` tag.

### Codex

```sh
npx --yes simplemotion24@preview install --host codex
```

Open the same folder in a fresh Codex session. Invoke `$simplemotion24`, attach a style reference image, and give it your brief. Use `$simplemotion24-profile` to save or reuse an approved style.

### Claude Code

```sh
npx --yes simplemotion24@preview install --host claude
```

Start Claude Code from the same folder, then invoke `/simplemotion24` with your brief and a style reference image. Use `/simplemotion24-profile` to save or reuse an approved style.

For a project you use with both hosts, run `npx --yes simplemotion24@preview install --host both`. To install from a download, put the [GitHub tarball](simplemotion24-0.9.0-dev.2.tgz) in your project and run `npm exec --yes --package=./simplemotion24-0.9.0-dev.2.tgz -- simplemotion24 install --host both`.

### Claude Code on the web

Open a cloud session with access to the npm registry. Ask Claude to run these commands from your working folder and report the results. [Cloud environment setup](https://code.claude.com/docs/en/cloud-environments)

```sh
npx --yes simplemotion24@preview install --host claude
node .claude/skills/simplemotion24/run.cjs doctor --host claude
```

Invoke `/simplemotion24` and provide an image file the session can read. If the command is missing, use `/reload-skills` where available or ask Claude to load `.claude/skills/simplemotion24/SKILL.md`. For browser control of a local project, start Claude Code in your creative folder and run `/remote-control`. Media files are written to the computer or cloud workspace where the session runs. [Skill discovery](https://code.claude.com/docs/en/skills#edit-a-skill-during-a-session) · [Remote Control](https://code.claude.com/docs/en/remote-control)

### Render tools

Motion exports use FFmpeg and ffprobe. Put them on PATH or set `SM24_FFMPEG` and `SM24_FFPROBE` to their executables. Browser rendering can use Playwright with a compatible Chromium browser. Add `--with-browser` to the installer to provision its optional Chromium headless shell. [FFmpeg downloads](https://ffmpeg.org/download.html)

## Creative direction

1. **Say what you want to make.** Start with a simple brief, or bring detailed specifications. Name the style reference that sets the palette, texture, typography, or light. Identify any subject reference that sets the shape and details, and any assets you want placed directly in the work.
2. **Clarify choices that affect the result.** The host can ask focused questions and suggest alternatives when a reference conflicts with the brief or a creative choice is open. For example, it can ask whether a product reveal should feel slow and cinematic or quick and energetic. A detailed brief can go straight to a reviewable proposal.
3. **Set the creative requirements.** Specify the shots, effects, exact words, or details you want preserved. Set delivery requirements such as dimensions, duration, frame rate, and output formats. Save an approved style as a profile to bring its palette, lighting, or motion preferences into other projects.
4. **Direct the production.** Approve the proposed direction before rendering. The host can choose code and tools that fit the brief, or bring in a finished render made with a tool you specify. Review the actual media and ask for revisions where needed.

## Edit and approve the shot timeline

For motion work, ask for a timeline you can edit in the conversation. Each shot can have a purpose, time range, framing, movement, lighting, and transition. An eight-second product reveal might look like this.

| Time | Shot | Direction |
| --- | --- | --- |
| 0–2 s | Establish | Hold the lamp in silhouette with soft side lighting. |
| 2–5 s | Reveal | Move closer as the lamp turns on and the ceramic texture becomes visible. |
| 5–8 s | Resolve | Settle on the product and hold the exact closing title. |

Give feedback in plain language. For example, “Start the reveal at one second, keep the warm lighting, and hold the closing title for three seconds.” The host revises the timeline and direction for your approval. A material creative change calls for a fresh approval before rendering the revision.

## Example brief

```text
Make an 8-second product film for this ceramic desk lamp.
Use references/look.png for its warm paper palette and soft side lighting.
Use references/lamp.png for the exact lamp shape and materials.

Propose a three-shot timeline I can edit. Show the start and end time,
framing, camera movement, lighting, and transition for each shot.
Keep the final title exactly “Light at rest”.
Deliver a silent 1920 × 1080 MP4 at 24 fps and a separate PNG still.
Wait for my approval before rendering.
```

## Outputs

Finished media goes to `exports/<job-id>/v001/`. Later deliveries get their own revision. Ask for a media ZIP or choose the assets and source files to include in an editable ZIP. The delivery receipt records technical checks. Review the rendered result for style, timing, and the details that matter to your brief.

## Build from source

```sh
npm ci
npm run build
npm pack --pack-destination ../
```

The TypeScript runtime lives in [`src/`](src/) and the shared host instructions are in [`skills/`](skills/). Use short project paths on Windows during rendering. The included tarball is development build `0.9.0-dev.2`.

## License

simplemotion24 is [MIT licensed](LICENSE). Dependencies and optional external tools retain their own licenses. [Third-party notices](THIRD_PARTY_NOTICES.md)
