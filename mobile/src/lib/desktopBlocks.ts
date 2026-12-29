/** Embedded widgets the desktop app edits (a `listen` block is the exception: the companion records and plays it, see MobileListenWidget): the companion shows them as neutral cards and never changes them. */
export const DESKTOP_BLOCKS = ["whiteboard", "spreadsheet", "pdf", "illustration"] as const;
export type DesktopBlockKind = (typeof DESKTOP_BLOCKS)[number];

export const isDesktopBlock = (lang: string): lang is DesktopBlockKind => (DESKTOP_BLOCKS as readonly string[]).includes(lang);

const nameOfSrc = (src: unknown) => {
  if (typeof src !== "string") return null;
  const last = decodeURIComponent(src.split("?")[0].split("/").pop() ?? "");
  return last || null;
};

/** One line saying what the block holds: its title or file name, else a plain description. */
export function blockSummary(kind: string, data: string): string {
  let json: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(data);
    if (parsed && typeof parsed === "object") json = parsed as Record<string, unknown>;
  } catch {
    json = null;
  }
  const title = typeof json?.title === "string" && json.title.trim() ? json.title.trim() : null;
  switch (kind) {
    case "whiteboard": {
      const n = Array.isArray(json?.elements) ? (json!.elements as unknown[]).length : 0;
      return title ?? (n ? `${n} ${n === 1 ? "element" : "elements"}` : "Empty board");
    }
    case "spreadsheet": {
      const sheets = Array.isArray(json?.sheets) ? (json!.sheets as unknown[]).length : 0;
      return title ?? nameOfSrc(json?.src) ?? (sheets ? `${sheets} ${sheets === 1 ? "sheet" : "sheets"}` : "Empty sheet");
    }
    case "pdf":
      return title ?? nameOfSrc(json?.src) ?? "PDF document";
    case "listen": {
      const secs = typeof json?.duration === "number" ? Math.round(json.duration) : null;
      const status = typeof json?.status === "string" ? json.status : null;
      if (secs) return `Voice recording · ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
      return status && status !== "idle" ? `Voice recording · ${status}` : "Voice recording";
    }
    case "illustration":
      return title ?? "Technical illustration";
    default:
      return title ?? "Desktop content";
  }
}
