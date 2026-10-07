# Resolution Plan: Phase 12.3 (Option 2 - Locked Mask Erasers)

## 1. Overview
The user prefers the pre-Phase 12 pixel-perfect visual erasing, which uses `destination-out` strokes. However, because these strokes are vectors, they could previously be accidentally selected and moved by the Select tool, causing confusion. We will retain the `destination-out` behavior but explicitly lock eraser strokes from selection. We will also port the Inline Markup Overlay (from Phase 12.2) to ensure markup shows in read-only notes.

## 2. Requirements

### A. Restore & Lock Mask Erasers (Option 2)
- You are starting from `phase-12.1`, which ALREADY uses `destination-out` strokes for `erase` and `lasso-erase`. **DO NOT** convert them to destructive object erasers. Keep them as `destination-out` masks.
- **The Fix:** In `desktop/src/components/MediaLightbox.tsx`, update the `select` tool logic so that eraser strokes (`isEraser(s.type)`) can **never** be selected. 
  - Ensure `setSelected` filters out eraser strokes.
  - Eraser masks must act as permanent, immovable transparent cutouts over the canvas.

### B. Strict Select Lasso
- Modify `lassoed()` in `MediaLightbox.tsx` so a stroke is only selected if 100% of its outline points are inside the lasso loop (e.g., `outline(stroke, 48).every((p) => insideLoop(p, loop))`).

### C. Inline Markup View
- The user needs to see the markup drawn in the lightbox inline in `NotePage.tsx` and `NoteEditor.tsx`.
- Export `drawStrokes`, `strokesByPage`, and `CommentPin` rendering from `MediaLightbox.tsx` (or a helper).
- Create a `MarkupOverlay` component (similar to what you did in 12.2) and embed it inside `NoteImage` and `ImageView`.
- It should fetch the `.json` sidecar and render a `<canvas>` containing the vectors perfectly overlaid on top of the `<img>`. 
- Ensure Comment Pins also render in this overlay so they are visible inline.

## 3. Implementation Instructions
1. Read this plan.
2. Edit `MediaLightbox.tsx`, `NotePage.tsx`, and `NoteEditor.tsx` to satisfy the requirements.
3. Run `npm run build` to verify compilation.
4. Stage and commit to `phase-12.3`. Do not merge to main.
