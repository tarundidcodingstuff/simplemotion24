# simplemotion24

**Creative direction and media production for Codex and Claude Code.** Bring your brief, references, and assets. Get a direction you can approve, then turn it into a verified video, GIF, or still.

[Quick start](#quick-start) · [Creative direction](#creative-direction) · [Example brief](#example-brief) · [Outputs](#outputs) · [MIT license](LICENSE)

## What it helps you make

| Format | Use it for |
| --- | --- |
| MP4 and GIF | Product reveals, technical explainers, motion graphics, and loops |
| PNG, JPEG, and WebP | Illustrations, cards, product stills, and campaign artwork |
| Media and editable ZIPs | Deliver finished files or share approved project assets and source |

## Quick start

Install Node.js 22.12 or newer. Download [`simplemotion24-0.9.0-dev.2.tgz`](simplemotion24-0.9.0-dev.2.tgz) from this repository, or clone the repository and copy the tarball. Put the tarball in the folder where you want to make your media. Open a terminal in that folder.

### Codex

```sh
npm exec --yes --package=./simplemotion24-0.9.0-dev.2.tgz -- simplemotion24 install --host codex
```

Open the same folder in a fresh Codex session. Invoke `$simplemotion24`, attach a style reference image, and give it your brief. Use `$simplemotion24-profile` to save or reuse an approved style.

### Claude Code

```sh
npm exec --yes --package=./simplemotion24-0.9.0-dev.2.tgz -- simplemotion24 install --host claude
```

Start Claude Code from the same folder, then invoke `/simplemotion24` with your brief and a style reference image. Use `/simplemotion24-profile` to save or reuse an approved style. To install for both hosts in the project, use `--host both`.

### Claude Code on the web

Open a cloud session on a GitHub repository with the tarball at its root. Ask Claude to run these commands from that workspace and report the results. [GitHub setup](https://code.claude.com/docs/en/web-quickstart#connect-github)

```sh
npm exec --yes --package=./simplemotion24-0.9.0-dev.2.tgz -- simplemotion24 install --host claude
node .claude/skills/simplemotion24/run.cjs doctor --host claude
```

Invoke `/simplemotion24` and provide an image file the session can read. If the command is missing, use `/reload-skills` where available or ask Claude to load `.claude/skills/simplemotion24/SKILL.md`. For browser control of a local project, start Claude Code in your creative folder and run `/remote-control`. Media files are written to the computer or cloud workspace where the session runs. [Skill discovery](https://code.claude.com/docs/en/skills#edit-a-skill-during-a-session) · [Remote Control](https://code.claude.com/docs/en/remote-control)

### Render tools

Motion exports use FFmpeg and ffprobe. Put them on PATH or set `SM24_FFMPEG` and `SM24_FFPROBE` to their executables. Browser rendering can use Playwright with a compatible Chromium browser. Add `--with-browser` to the installer to provision its optional Chromium headless shell. [FFmpeg downloads](https://ffmpeg.org/download.html)

## Creative direction

1. **Give each reference a role.** A style reference can guide the palette, materials, texture, typography, or light. A subject reference establishes what the object should look like. Label any asset you want used directly, such as a logo or product photo.
2. **Ask for a treatment.** The host proposes a concept and explains how it uses your references. For motion, ask for a shot-by-shot plan covering the purpose of each shot, framing, camera movement, timing, and transitions. When a consequential choice is open, it can suggest alternatives or ask a focused question.
3. **Approve what you want to keep.** Lock exact copy, subject details, visual choices, and delivery settings. Ask for changes to a specific shot or element before production. A reusable style profile can carry palette, lighting, or motion preferences into another project.
4. **Produce and review.** The host can choose its own code and tools within the approved direction. It inspects the actual result, while simplemotion24 handles technical checks, revisions, and delivery. A finished render from a tool you already use can go through the same review and export workflow.

## Example brief

```text
Make an 8-second product film for this ceramic desk lamp.
Use references/look.png for its warm paper palette and soft side lighting.
Use references/lamp.png for the exact lamp shape and materials.

Suggest a three-shot treatment. For each shot, explain its purpose,
framing, camera movement, lighting, transition, and duration.
Keep the final title exactly “Light at rest”.
Deliver a silent 1920 × 1080 MP4 at 24 fps and a separate PNG still.
Wait for my approval before rendering.
```

Give the host the level of direction you already have. A detailed brief can go straight to a short approval recap. An open brief leaves room for shot ideas, visual effects, and alternative treatments.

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
