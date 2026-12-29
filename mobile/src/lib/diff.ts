export type DiffLine = { kind: "same" | "add" | "del"; text: string };
export type DiffRow = DiffLine | { kind: "fold"; count: number };

export const CONTEXT_LINES = 3;

/** Line diff via longest common subsequence (the desktop's own); notes are small enough for the O(n·m) table. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.split("\n");
  const b = after.split("\n");
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ kind: "del", text: a[i++] });
    } else {
      out.push({ kind: "add", text: b[j++] });
    }
  }
  while (i < a.length) out.push({ kind: "del", text: a[i++] });
  while (j < b.length) out.push({ kind: "add", text: b[j++] });
  return out;
}

/** Changed lines with `CONTEXT_LINES` around them; longer unchanged stretches fold into one row. */
export function foldDiff(lines: DiffLine[], context = CONTEXT_LINES): DiffRow[] {
  const near = lines.map((_, idx) => lines.slice(Math.max(0, idx - context), idx + context + 1).some((l) => l.kind !== "same"));
  const rows: DiffRow[] = [];
  lines.forEach((line, idx) => {
    if (near[idx]) rows.push(line);
    else {
      const last = rows[rows.length - 1];
      if (last && last.kind === "fold") last.count++;
      else rows.push({ kind: "fold", count: 1 });
    }
  });
  return rows;
}

export const diffCounts = (lines: DiffLine[]) => ({ added: lines.filter((l) => l.kind === "add").length, removed: lines.filter((l) => l.kind === "del").length });

/** The note as it reads on disk: a simple front-matter block, then the content (the desktop's `noteText`). */
export function noteText(content: string, frontmatter: Record<string, unknown>): string {
  const keys = Object.keys(frontmatter);
  if (keys.length === 0) return content;
  const lines = keys.map((k) => {
    const v = frontmatter[k];
    return `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`;
  });
  return `---\n${lines.join("\n")}\n---\n${content}`;
}
