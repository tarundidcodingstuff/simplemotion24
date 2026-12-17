# Local rendering

After approval, choose the technique that serves the direction. Native HTML, CSS, SVG, Canvas, JavaScript and custom frame generators are all valid. Three.js, Motion Canvas, Anatomy and a separately installed Sculta are optional. Bring in one only when a specific visual need warrants it.

## Finished media from your own code

Run `job import ID master.png` to verify one project-local finished file and retain its original bytes. For several outputs, use a plan such as `{"outputs":[{"outputId":"still","media":"still.png"},{"outputId":"clip","media":"clip.mp4","dependencies":["scene.mjs"]}]}` with `job render ID plan.json`. IDs match the approved outputs. Declare source files as dependencies when you need an editable bundle. A plan may also combine imported and rendered outputs.

Match the approved dimensions and timing. For H.264 MP4, deliver yuv420p with limited-range BT.709 video. If encoding with FFmpeg, perform the appropriate color conversion for your source, then label the converted result with `-color_range tv -colorspace bt709 -color_trc bt709 -color_primaries bt709`. GIF timing and looping must match the approval. Use the supplied encoder when the approval specifies a particular audio asset, CRF or still quality setting.

## Supplied renderer

Use local assets and fonts. Keep frames reproducible. Evaluate shot frame `i` at `i/fps` and set seeded randomness or simulation time explicitly. Plan cumulative shot boundaries in frames and use half-open ranges. For loops, stop before the repeated end pose.

| Scene engine | Source contract |
|---|---|
| `module` (default) | Local `.mjs` exports named or default `renderFrame(context)`. Return an SVG string or image bytes at the requested size. |
| `browser` | Local HTML assigns `globalThis.renderFrame(context)`. Finish drawing before the callback resolves. The renderer waits for fonts and captures at the configured viewport. Declare local scripts, fonts and other assets as dependencies. |
| `frames` | Directory of finished PNG files named `000000.png`, `000001.png`, and so on, at the approved size. |

`context` contains shot-local `frame` (zero-based), `frames`, `time`, `fps`, `width`, `height` and `seed`. A script can generate any original scene that meets this contract. For finished frames, author them with any external tool and pass the directory as `source`.

Place scene sources in a job-local workspace and build one render plan. Every output names its approved output ID and the scenes with their exact frame counts. Each `source` and `dependencies` entry is relative to `sourceRoot`. Set `sourceRoot` relative to the project root. Add scene dependencies including fonts, imported modules, local imagery and meshes so changed assets regenerate affected frames. Use `inputKeys` for the relevant approved inputs (`copy`, `direction:<key>`, `reference:<id>`, `profile`). Omit `inputKeys` if unsure. Existing verified work can be reused when the inputs, rendering settings and scene code agree.

```json
{
  "sourceRoot": "work",
  "outputs": [{
    "outputId": "master",
    "scenes": [{
      "id": "opening",
      "frames": 144,
      "source": "opening.mjs",
      "engine": "module",
      "dependencies": ["typeface.woff2", "palette.json"],
      "inputKeys": ["copy", "direction:lighting", "reference:style-a"],
      "seed": 84
    }]
  }]
}
```

Use `job preview ID plan.json` when a proof helps you inspect a risky frame or motion sample. Use `job render ID plan.json` for the approved deliverables. Keep timing and resolution at the approved values. If an export limit or format constraint requires a change, seek approval or offer a derivative beside the approved version.

Use even dimensions for standard H.264 MP4. Choose GIF frame rates with exactly representable delays in whole centiseconds and specify whether the file loops. For audio, set the MP4 output's `audio` to a cleared brief asset ID. Prepare any trims, fades and levels in the approved asset and check playback synchronization. Use `encoding` settings such as MP4 `crf` or still-image `quality` when needed. Encoding-only changes can reuse the same frames.

For long jobs, measure a representative segment, intermediate size and available disk before committing. Evaluate low-resolution previews and targeted detail crops. Choose assembly or cache boundaries based on what can realistically be reused. For online dependencies, obtain the chosen assets during setup and run the render locally with pinned sources.
