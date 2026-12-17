# Profile operations

Run `node "<path to run.cjs alongside SKILL.md>" --root "<creative project directory>" profile …`. Launch from the project directory or specify its path with `--root`. Use the same user account to access profiles from either host.

| Intent | Operation |
|---|---|
| Browse | `profile list` |
| Read a saved revision | `profile inspect ID [revision]` |
| Create or add a revision | `profile save ID profile.json` |
| Copy under a new ID | `profile duplicate ID NEWID` |
| Export for local transfer | `profile export ID target.json` |
| Delete versions | `profile delete ID --confirm` after the user confirms |

Save a full profile with a style summary and at least one readable visual example. Use `permission: "copy"` only with the user's permission to retain the original. Use `"link"` for a durable local path. For a moved linked image, save a new revision with its new path and known `sha256` to match its content. Use a new analysis if the image itself changes.

```json
{
  "name": "Midnight paper",
  "style": { "paletteRoles": { "field": "#152638", "ink": "#EEE7D4" }, "material": "Layered uncoated stock" },
  "images": [{ "path": "style-reference.png", "permission": "link" }],
  "locked": { "texture": "Visible paper grain" },
  "preferences": { "light": "Soft grazing key", "motion": "Gentle parallax" },
  "components": ["paper-depth"],
  "exclusions": ["Previous client marks"]
}
```

Add a `directionPreset` only when requested. A project's brief selects a profile using `profile: {"id":"profile-id","revision":1,"overrides":{}}`. Project overrides are for flexible preferences. Resolve a request to change a locked requirement explicitly. Existing jobs retain snapshots of the profile versions they used. Deleting a profile stops future use and leaves those job snapshots in place.

Export writes style metadata and reference hashes, so image bytes and local reference paths stay private. To reuse an exported style elsewhere, supply the matching image files with permission. Check image permissions for sharing separately from permission to keep a local copy.
