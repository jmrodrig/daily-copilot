import { isServerPath } from "./localPaths";

/**
 * Reference pills are saved as plain markdown links marked by their title (shared with the desktop app):
 *   [Order the steel](/tasks/backlog?taskId=12 "ref:task")
 *   [Design review](/note?space=1&path=C7801%2Freview.md "ref:note")
 *   [Supplier site](https://example.com "ref:url")
 */
export type RefKind = "task" | "note" | "url";
export type RefPillAttrs = { kind: RefKind; href: string; label: string };

export const REF_KINDS: RefKind[] = ["task", "note", "url"];
const REF_TITLE = /^ref:(task|note|url)$/;
export const PILL = /^\[((?:\\.|[^\\\]\n])*)\]\(<?([^\n"()]+?)>?(?:\s+"ref:(task|note|url)")?\s*\)/;

/** The id in a task link (`?taskId=12`), or null. */
export function taskIdFromHref(href: string): number | null {
  try {
    const params = new URL(href, "http://x").searchParams;
    return Number(params.get("taskId") ?? params.get("task")) || null;
  } catch {
    return null;
  }
}

/** The kind of a link saved as a pill (by its title), or inferred from its href, or null for an ordinary link. */
export function refKind(title?: string | null, href?: string | null): RefKind | null {
  const match = title ? REF_TITLE.exec(title) : null;
  if (match) return match[1] as RefKind;
  if (!href) return null;
  if (taskIdFromHref(href) !== null || /^\/tasks\/\d+/.test(href)) return "task";
  if (href.startsWith("/note?") || href.startsWith("/notes?") || /\.md($|[?#])/i.test(href)) return "note";
  if (isServerPath(href)) return "url";
  return null;
}

/** The path of the note a note pill points at (relative to content/), whichever form its href takes. */
export function notePathFromHref(href: string): string {
  if (href.startsWith("/note?") || href.startsWith("/notes?")) {
    return new URL(href, "http://x").searchParams.get("path") ?? href;
  }
  try {
    return decodeURIComponent(href);
  } catch {
    return href;
  }
}

export const noteHref = (spaceId: number, path: string) => `/note?${new URLSearchParams({ space: String(spaceId), path })}`;

export const unescapeLabel = (label: string) => label.replace(/\\(.)/g, "$1");
const escapeLabel = (label: string) => label.replace(/[\\[\]*_`<>]/g, "\\$&");
const encodeHref = (href: string) => href.replace(/[\s()"<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
/** A server path (`C:\My Files`) is read back as it was: nothing on the backend decodes it. */
export const decodeHref = (href: string) =>
  isServerPath(href) && !/^file:/i.test(href) ? href.replace(/%(09|0A|0D|20|22|28|29|3C|3E)/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))) : href;

/** A pill as saved in markdown: `[label](href "ref:kind")`. */
export function pillMarkdown({ kind, href, label }: RefPillAttrs): string {
  return `[${escapeLabel(label || href)}](${encodeHref(href)} "ref:${REF_KINDS.includes(kind) ? kind : "url"}")`;
}

/** Whether an href is a web URL a pill may open. */
export const isHttpUrl = (href: string) => /^https?:\/\//i.test(href);
