# Visual review

Inspect the encoded media. For a still, check composition, scale, material and edge detail, exact copy and readable typography at intended viewing size. For motion, inspect the first, focal and final moments of each shot, frames on both sides of important cuts and real-time playback around fast or fine details. Check continuity, shadows, color, timing, easing and temporal artifacts. For loops, check final-to-first motion and the intended virtual end pose. Compare the result against the approved design, references and subject constraints.

Use extracted frames, a contact sheet, video playback or brief samples around faults. A clear composition and strong reference fidelity can matter more than extra detail. Compare technical flags for blanks, frozen ranges and abrupt luminance changes against intended cuts or holds. File integrity and artistic assessment are separate.

Record a candidate's review with `job review ID findings.json`:

```json
{
  "result": "pass",
  "reviewer": "Host visual review",
  "notes": "Describe what was viewed and the most consequential observations.",
  "samples": ["master at 00:01.00", "still at target size"]
}
```

For a specific issue, use `job review ID --revise "What you observed at the affected shot, asset or frame"` or a findings file with `"result":"revise"`. Keep the prior revision. Stop after two unsuccessful automatic attempts at a defect, or earlier when the failure repeats with no progress. If required media cannot be viewed, use `pending` and describe the missing review. Request the user's evaluation when needed.

When numeric scores help compare revisions, set optional `scores` with integer values from 1 to 5 for applicable qualities. A 3 requires visible revision, a 4 is suitable for delivery and a 5 is exceptional. Wrong copy, missing required objects and unapproved changes require correction regardless of scores.
