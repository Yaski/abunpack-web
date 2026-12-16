---
name: update-unbound
description: Bump the Unbound submodule and re-apply the edits this project makes to it (wasm build, payload ranges, opening progress, LZMA decoder). Use when asked to update Unbound, bump the submodule, fix a broken wasm build after an upstream change, or when tools/unbound_changes.mjs reports a lost anchor.
---

# Updating Unbound

`unbound/` is a git submodule of `https://github.com/ShayperCool/unbound`. This project does not copy
Unbound's code: it depends on `unbound-bundle` and `unbound-yaml` by path, and carries its own small
set of edits in `tools/unbound_changes.mjs`. The edits are exact-text replacements with a marker each,
not a diff, so they survive most upstream movement and fail loudly when they do not.

## The loop

1. **Move the submodule**

   ```bash
   git -C unbound fetch origin
   git -C unbound log --oneline -5 origin/main        # what is new
   git -C unbound checkout <commit>                   # pin it exactly
   ```

2. **See where the edits stand**

   ```bash
   node tools/unbound_changes.mjs --check
   ```

   - `already` — the change is in place (upstream carries it, or a previous run applied it).
   - `would apply` — the anchor still matches; `--apply` will write it.
   - `FAIL` — the anchor is gone. The message prints the exact text that could not be found.

3. **Re-anchor what moved.** Open the file the message names, find the code the change describes
   (the table in `docs/unbound-edits.md` says what each change is for), and update the edit in
   `tools/unbound_changes.mjs`. Anchors should be a few stable lines,
   not a whole function; prefer a comment or a signature that a reader recognises.

4. **Apply and build**

   ```bash
   node tools/unbound_changes.mjs --apply
   node tools/build-wasm.mjs
   ```

   The build must be warning-free. A `non-exhaustive patterns` error is the usual sign that a new
   `Value` arm or a new match over `Value` appeared: extend `yaml-blob` / `blob-writer` the same way
   (a `Blob` arm, additive).

5. **Verify**

   ```bash
   node tools/build-wasm.mjs          # must be warning-free
   npm run build                      # in web/: tsc --noEmit + vite build
   ```

   Then open the page (`npm run dev` in `web/`) and load a bundle set: a texture, a model and a clip
   are the quickest way to see that the core still reads real data.

6. **Commit** the new submodule commit (`git add unbound`) together with any edit that had to be
   re-anchored, and say in the message which upstream commits were picked up.

## Rules

- Never commit local changes inside `unbound/`: `git -C unbound status` must stay clean. The delta
  against upstream is the script's work, not the submodule's.
- Never weaken an anchor to "make it apply" — a silent mismatch is worse than a loud failure. If the
  anchor needs to become vaguer, first check what upstream changed and whether the change is still
  needed at all.
- When upstream gains one of these changes itself, its marker is already present: the edit reports
  `already` and can be deleted from the script in a separate commit, with the submodule pinned to
  the commit that carries it.
- Keep `docs/unbound-edits.md` in step with the script: it is what a reader (and the next agent)
  reads to understand why each edit exists.
