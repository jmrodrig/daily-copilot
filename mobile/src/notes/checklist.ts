/** Markdown checklist helpers: flip one task marker in place, and count a document's checklist items. */

/** A list marker followed by `[ ]`, `[x]` or `[X]`, anchored at the start of the string it is tested against. */
export const TASK_MARKER = /^((?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\])/;

/** Whether `offset` (a list item's start in the markdown) points at a task marker. */
export function canToggleChecklistAtOffset(markdown: string, offset: number): boolean {
  if (!Number.isInteger(offset) || offset < 0 || offset >= markdown.length) return false;
  return TASK_MARKER.test(markdown.slice(offset, offset + 40));
}

/** Flips only the one byte between the brackets (` ` ↔ `x`); everything else stays identical. Null if `offset` isn't a task marker. */
export function toggleChecklistAtOffset(markdown: string, offset: number, checked: boolean): string | null {
  if (!Number.isInteger(offset) || offset < 0 || offset >= markdown.length) return null;
  const match = TASK_MARKER.exec(markdown.slice(offset, offset + 40));
  if (!match) return null;
  const at = offset + match[1].length;
  const current = markdown[at];
  if (current !== " " && current !== "x" && current !== "X") return null;
  return markdown.slice(0, at) + (checked ? "x" : " ") + markdown.slice(at + 1);
}

/** Every GFM checklist item outside fenced code: nested, quoted, ordered or not. */
export function countChecklistItems(markdown: string): { done: number; total: number } {
  let done = 0;
  let total = 0;
  let fence: string | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const stripped = line.replace(/^(?:[ \t]*>)*[ \t]*/, "");
    const f = /^(`{3,}|~{3,})/.exec(stripped);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const m = TASK_MARKER.exec(stripped);
    if (m) {
      total += 1;
      if (m[2] !== " ") done += 1;
    }
  }
  return { done, total };
}
