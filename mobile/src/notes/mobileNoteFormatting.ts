import {
  Extension,
  Mark,
  Node,
  decodeHtmlEntities,
  encodeHtmlEntities,
  mergeAttributes,
  type JSONContent,
  type MarkdownRendererHelpers,
  type MarkdownToken,
} from "@tiptap/core";
import Heading from "@tiptap/extension-heading";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import Paragraph from "@tiptap/extension-paragraph";
import { Table, TableCell, TableHeader } from "@tiptap/extension-table";
import { TextStyle } from "@tiptap/extension-text-style";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { ReactNodeViewRenderer } from "@tiptap/react";
import katex from "katex";
import type { Element, Root } from "hast";
import { defaultSchema, type Options as SanitizeSchema } from "rehype-sanitize";

import { blockSummary, DESKTOP_BLOCKS, type DesktopBlockKind } from "../lib/desktopBlocks";
import { isServerPath } from "../lib/localPaths";
import { MobileListenNodeView } from "./MobileListenWidget";
import { MobilePillNodeView } from "./RefPill";
import { decodeHref, PILL, pillMarkdown, REF_KINDS, refKind, unescapeLabel, type RefKind, type RefPillAttrs } from "../lib/refs";

/*
 * The companion reads and writes the same markdown as the desktop editor (desktop/src/components/noteFormatting.ts):
 *   - text colour: `<span style="color: #e5484d">…</span>`, alignment: `<div style="text-align: center">` blocks,
 *     table cell tints, resized `<img>` tags;
 *   - widgets (whiteboard, spreadsheet, pdf, listen, illustration): a fenced block of one-line JSON. The companion holds
 *     each as an opaque atom whose payload it never parses for editing, and refuses any edit that would remove one.
 * Keep these tokenizers in step with the desktop file.
 */

/** Hex colours, as the picker gives them, or the rgb() ones the browser turns pasted styles into. */
export const COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i;
const SPAN = /^<span style="color: ?([^";<>]+?);?">([\s\S]*?)<\/span>/;
const CELL_SPAN_OPEN = /^<span style="background-color: ?([^";<>]+?);?">$/;
const ALIGNED_BLOCK = /^<div style="text-align: ?(left|center|right);?">\n+([\s\S]*?)\n+<\/div>(?:\n+|$)/;
const ALIGNMENTS = ["left", "center", "right"] as const;

export const ColoredTextStyle = TextStyle.extend({
  markdownTokenName: "coloredSpan",
  markdownTokenizer: {
    name: "coloredSpan",
    level: "inline",
    start: (src: string) => src.indexOf("<span style="),
    tokenize(src, _tokens, lexer) {
      const match = SPAN.exec(src);
      if (!match || !COLOR.test(match[1])) return undefined;
      return { type: "coloredSpan", raw: match[0], color: match[1], tokens: lexer.inlineTokens(match[2]) };
    },
  },
  parseMarkdown: (token, h) => h.applyMark("textStyle", h.parseInline(token.tokens ?? []), { color: token.color }),
  renderMarkdown: (node, h) => {
    const color = node.attrs?.color;
    const content = h.renderChildren(node);
    return typeof color === "string" && COLOR.test(color) ? `<span style="color: ${color}">${content}</span>` : content;
  },
});

function aligned(node: JSONContent, markdown: string, parentType?: string | null): string {
  const align = node.attrs?.textAlign;
  if (parentType !== "doc" || !markdown.trim() || align === "left" || !ALIGNMENTS.includes(align)) return markdown;
  return `<div style="text-align: ${align}">\n\n${markdown}\n\n</div>`;
}

export const AlignedParagraph = Paragraph.extend({
  renderMarkdown(node, h, ctx) {
    return aligned(node, this.parent?.(node, h, ctx) ?? "", ctx.parentType);
  },
  parseMarkdown(token, h) {
    const tokens = token.tokens ?? [];
    if (tokens.length === 1 && tokens[0].type === "image") return h.createNode("paragraph", null, h.parseInline(tokens));
    return this.parent?.(token, h) ?? [];
  },
});

export const AlignedHeading = Heading.extend({
  renderMarkdown(node, h, ctx) {
    return aligned(node, this.parent?.(node, h, ctx) ?? "", ctx.parentType);
  },
});

export const AlignedBlocks = Extension.create({
  name: "alignedBlocks",
  markdownTokenName: "alignedBlock",
  markdownTokenizer: {
    name: "alignedBlock",
    level: "block",
    start: (src: string) => src.indexOf("<div style="),
    tokenize(src, _tokens, lexer) {
      const match = ALIGNED_BLOCK.exec(src);
      if (!match) return undefined;
      return { type: "alignedBlock", raw: match[0], align: match[1], tokens: lexer.blockTokens(match[2]) };
    },
  },
  parseMarkdown: (token, h) =>
    h
      .parseChildren(token.tokens ?? [])
      .map((node) =>
        node.type === "paragraph" || node.type === "heading" ? { ...node, attrs: { ...node.attrs, textAlign: token.align } } : node,
      ),
});

const backgroundColor = {
  backgroundColor: {
    default: null,
    parseHTML: (element: HTMLElement) => (COLOR.test(element.style.backgroundColor) ? element.style.backgroundColor : null),
    renderHTML: (attrs: Record<string, unknown>) =>
      typeof attrs.backgroundColor === "string" && COLOR.test(attrs.backgroundColor) ? { style: `background-color: ${attrs.backgroundColor}` } : {},
  },
};

export const ColoredTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...backgroundColor };
  },
});

export const ColoredTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...backgroundColor };
  },
});

const FULL_WIDTH = 400;
const SIZED_TABLE = /^<div style="width: ?(\d{1,3})%;?">\n+([\s\S]*?)\n+<\/div>(?:\n+|$)/;

/** A table or image width in percent other than the column's, or null. */
export function mediaWidth(value: unknown): number | null {
  const width = Number(value);
  return Number.isInteger(width) && width >= 1 && width <= FULL_WIDTH && width !== 100 ? width : null;
}

const SizedTableBlocks = Extension.create({
  name: "sizedTableBlocks",
  markdownTokenName: "sizedTable",
  markdownTokenizer: {
    name: "sizedTable",
    level: "block",
    start: (src: string) => src.indexOf("<div style="),
    tokenize(src, _tokens, lexer) {
      const match = SIZED_TABLE.exec(src);
      const width = match && mediaWidth(match[1]);
      if (!match || !width) return undefined;
      return { type: "sizedTable", raw: match[0], width, tokens: lexer.blockTokens(match[2]) };
    },
  },
  parseMarkdown: (token, h) =>
    h.parseChildren(token.tokens ?? []).map((node) => (node.type === "table" ? { ...node, attrs: { ...node.attrs, width: token.width } } : node)),
});

type CellToken = { tokens?: MarkdownToken[]; align?: unknown; color?: string };
type TableToken = MarkdownToken & { header?: CellToken[]; rows?: CellToken[][] };

/**
 * A table whose cells keep their tint (a background-coloured span) and width (a width div) in the markdown. The
 * companion edits cell text only: no row or column commands, so a table's shape and tints round-trip untouched.
 */
export const ColoredTable = Table.extend({
  addExtensions() {
    return [SizedTableBlocks];
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (element: HTMLElement) => mediaWidth(element.getAttribute("data-width")),
        renderHTML: (attrs: Record<string, unknown>) => {
          const width = mediaWidth(attrs.width);
          return width ? { "data-width": String(width) } : {};
        },
      },
    };
  },
  renderMarkdown(node, h, ctx) {
    const wraps = new Map<unknown, { open: string; close: string }>();
    for (const row of node.content ?? []) {
      for (const cell of row.content ?? []) {
        const color = cell.attrs?.backgroundColor;
        const content = cell.content ?? [];
        if (typeof color !== "string" || !COLOR.test(color) || !content.length) continue;
        const open = `<span style="background-color: ${color}">`;
        if (content.length === 1) {
          wraps.set(content, { open, close: "</span>" });
        } else {
          wraps.set(content[0], { open, close: "" });
          wraps.set(content[content.length - 1], { open: "", close: "</span>" });
        }
      }
    }
    const helpers: MarkdownRendererHelpers = {
      ...h,
      renderChildren: (nodes, separator) => {
        const markdown = h.renderChildren(nodes, separator);
        const wrap = wraps.get(nodes);
        return wrap ? `${wrap.open}${markdown}${wrap.close}` : markdown;
      },
    };
    const markdown = this.parent?.(node, helpers, ctx) ?? "";
    const width = mediaWidth(node.attrs?.width);
    return width ? `<div style="width: ${width}%">\n\n${markdown.trim()}\n\n</div>` : markdown;
  },
  parseMarkdown(token, h) {
    const table = token as TableToken;
    const unwrap = (cell: CellToken): CellToken => {
      const tokens = cell.tokens ?? [];
      const open = tokens[0]?.type === "html" ? CELL_SPAN_OPEN.exec(tokens[0].raw ?? "") : null;
      const close = tokens[tokens.length - 1];
      if (!open || !COLOR.test(open[1]) || tokens.length < 2 || close.type !== "html" || close.raw?.trim() !== "</span>") return cell;
      return { ...cell, tokens: tokens.slice(1, -1), color: open[1] };
    };
    const header = table.header?.map(unwrap);
    const rows = table.rows?.map((row) => row.map(unwrap));
    const colors = [...(header ?? []), ...(rows ?? []).flat()].map((cell) => cell.color);
    const parsed = this.parent?.({ ...table, header, rows }, h);
    if (!parsed || Array.isArray(parsed)) return parsed ?? [];
    let i = 0;
    for (const row of parsed.content ?? []) {
      for (const cell of row.content ?? []) {
        const color = colors[i++];
        if (color) cell.attrs = { ...cell.attrs, backgroundColor: color };
      }
    }
    return parsed;
  },
});

/** Read-only view: a cell holding only a tinted span takes the tint itself. */
export function liftCellColors() {
  return (tree: Root) => {
    const visit = (node: Root | Element) => {
      for (const child of node.children) {
        if (child.type !== "element") continue;
        if (child.tagName === "td" || child.tagName === "th") {
          const content = child.children.filter((c) => !(c.type === "text" && !c.value.trim()));
          const span = content[0];
          if (content.length === 1 && span.type === "element" && span.tagName === "span") {
            const match = /^background-color: ?([^;]+);?$/.exec(String(span.properties.style ?? ""));
            if (match && COLOR.test(match[1])) {
              child.properties = { ...child.properties, style: `background-color: ${match[1]}` };
              child.children = span.children;
            }
          }
        }
        visit(child);
      }
    };
    visit(tree);
  };
}

const IMAGE_STYLE = "display: block; margin: 0 auto";
const IMAGE_WIDTH = /^(\d{1,3})%$/;
const SIZED_IMAGE = /^<img src="([^"<>]*)" alt="([^"<>]*)"(?: title="([^"<>]*)")? width="(\d{1,3})%" style="display: block; margin: 0 auto" ?\/?>/;
const IMAGES_LINE = String.raw`(?:${SIZED_IMAGE.source.slice(1)}[ \t]*)+`;
const SIZED_IMAGE_LINE = new RegExp(String.raw`^${IMAGES_LINE}(?:\n+|$)`);
const ANY_SIZED_IMAGE_LINE = new RegExp(String.raw`^${IMAGES_LINE}$`, "m");
const attribute = (value: unknown) => encodeHtmlEntities(String(value ?? "")).replace(/"/g, "&quot;");

const SizedImageTags = Extension.create({
  name: "sizedImageTags",
  markdownTokenName: "sizedImage",
  markdownTokenizer: {
    name: "sizedImage",
    level: "inline",
    start: (src: string) => src.indexOf("<img src="),
    tokenize(src) {
      const match = SIZED_IMAGE.exec(src);
      const width = match && mediaWidth(match[4]);
      if (!match || !width) return undefined;
      const [href, text, title] = match.slice(1, 4).map((value) => (value === undefined ? undefined : decodeHtmlEntities(value)));
      return { type: "sizedImage", raw: match[0], href, text, title, width };
    },
  },
  parseMarkdown: (token, h) => h.createNode("image", { src: token.href, alt: token.text || null, title: token.title || null, width: token.width }),
});

const SizedImageLines = Extension.create({
  name: "sizedImageLines",
  markdownTokenName: "sizedImageLine",
  markdownTokenizer: {
    name: "sizedImageLine",
    level: "block",
    start: (src: string) => src.search(ANY_SIZED_IMAGE_LINE),
    tokenize(src, _tokens, lexer) {
      const match = SIZED_IMAGE_LINE.exec(src);
      if (!match) return undefined;
      return { type: "sizedImageLine", raw: match[0], tokens: lexer.inlineTokens(match[0].trim()) };
    },
  },
  parseMarkdown: (token, h) => h.createNode("paragraph", null, h.parseInline(token.tokens ?? [])),
});

/** An image with a preserved width (a percentage of the column); the companion never resizes it. */
export const SizedImage = Image.extend({
  addExtensions() {
    return [SizedImageTags, SizedImageLines];
  },
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (element: HTMLElement) => mediaWidth(IMAGE_WIDTH.exec(element.getAttribute("width") ?? "")?.[1]),
        renderHTML: (attrs: Record<string, unknown>) => {
          const width = mediaWidth(attrs.width);
          return width ? { width: `${width}%`, style: IMAGE_STYLE } : {};
        },
      },
      height: { default: null, rendered: false },
    };
  },
  renderMarkdown(node, h, ctx) {
    const width = mediaWidth(node.attrs?.width);
    if (!width) return this.parent?.(node, h, ctx) ?? "";
    const { src, alt, title } = node.attrs ?? {};
    return `<img src="${attribute(src)}" alt="${attribute(alt)}"${title ? ` title="${attribute(title)}"` : ""} width="${width}%" style="${IMAGE_STYLE}" />`;
  },
});

const CSS_COLOR = String.raw`(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))`;
const CELL_STYLE = new RegExp(`^background-color: ?${CSS_COLOR};?$`, "i");
const DRIVE_LETTERS = Array.from({ length: 26 }, (_, i) => String.fromCharCode(97 + i)).flatMap((c) => [c, c.toUpperCase()]);

/**
 * The sanitizer schema for the viewer: GitHub's defaults plus colours, alignment, cell tints and image widths. Drive
 * letters and `file:` are allowed through only so a link keeps its path to be shown as inert text (see NoteViewer).
 */
export const NOTE_HTML_SCHEMA: SanitizeSchema = {
  ...defaultSchema,
  protocols: { ...defaultSchema.protocols, href: [...(defaultSchema.protocols?.href ?? []), "file", "smb", ...DRIVE_LETTERS] },
  attributes: {
    ...defaultSchema.attributes,
    span: [...(defaultSchema.attributes?.span ?? []), ["style", new RegExp(`^(background-)?color: ?${CSS_COLOR};?$`, "i")]],
    div: [...(defaultSchema.attributes?.div ?? []), ["style", /^text-align: ?(left|center|right);?$/]],
    td: [...(defaultSchema.attributes?.td ?? []), ["style", CELL_STYLE]],
    th: [...(defaultSchema.attributes?.th ?? []), ["style", CELL_STYLE]],
    img: [...(defaultSchema.attributes?.img ?? []), ["width", IMAGE_WIDTH], ["style", IMAGE_STYLE]],
  },
};

// ---- Desktop-only widgets ------------------------------------------------------------------------------------------------

const FENCE = (kind: string) => new RegExp(String.raw`^ {0,3}\`\`\`${kind}[ \t]*\n([\s\S]*?)\n? {0,3}\`\`\`[ \t]*(?:\n+|$)`);

/** The card a desktop widget shows as, in the editor: a lock, its type, a one-line summary and "Edit on desktop". */
export function desktopCard(kind: string, data: string): HTMLElement {
  const dom = document.createElement("div");
  dom.className = "desktop-card";
  dom.contentEditable = "false";
  dom.draggable = false;
  dom.setAttribute("data-desktop-block", kind);
  dom.innerHTML =
    '<span class="lock"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg></span>' +
    '<span style="min-width:0;flex:1"><span class="kind" style="display:block"></span><span class="summary" style="display:block"></span></span>' +
    '<span class="cap">Edit on desktop</span>';
  dom.querySelector(".kind")!.textContent = kind.toUpperCase();
  dom.querySelector(".summary")!.textContent = blockSummary(kind, data);
  return dom;
}

/**
 * A widget block as an opaque atom: it keeps the fenced payload in `data`, byte for byte, and writes it back as it
 * came (on one line, with no backtick that could end the fence, exactly as the desktop does).
 */
function desktopBlock(kind: DesktopBlockKind | "listen", empty: string) {
  return Node.create({
    name: kind,
    group: "block",
    atom: true,
    selectable: true,
    draggable: false,
    addAttributes() {
      return {
        data: {
          default: empty,
          parseHTML: (element: HTMLElement) => element.getAttribute(`data-${kind}`) ?? empty,
          renderHTML: (attrs: Record<string, unknown>) => ({ [`data-${kind}`]: String(attrs.data ?? empty) }),
        },
      };
    },
    parseHTML() {
      return [{ tag: `div[data-${kind}]` }];
    },
    renderHTML({ HTMLAttributes }) {
      return ["div", HTMLAttributes];
    },
    addNodeView() {
      return ({ node }) => ({ dom: desktopCard(kind, String(node.attrs.data ?? "")) });
    },
    markdownTokenName: kind,
    markdownTokenizer: {
      name: kind,
      level: "block",
      start: (src: string) => src.indexOf("```" + kind),
      tokenize(src) {
        const match = FENCE(kind).exec(src);
        if (!match) return undefined;
        return { type: kind, raw: match[0], text: match[1].trim() };
      },
    },
    parseMarkdown: (token, h) => h.createNode(kind, { data: (token.text as string | undefined) || empty }),
    renderMarkdown: (node) => {
      const data = String(node.attrs?.data ?? empty).replace(/\r?\n/g, " ").replace(/`/g, "\\u0060");
      return "```" + kind + "\n" + data + "\n```";
    },
  });
}

export const DesktopBlocks = [
  desktopBlock("whiteboard", '{"grid":true,"elements":[],"markup":{"strokes":[],"comments":[]}}'),
  desktopBlock("spreadsheet", "{}"),
  desktopBlock("pdf", "{}"),
  desktopBlock("listen", '{"id":"","status":"idle"}'),
  desktopBlock("illustration", "{}"),
];

/** The listen block is the one widget the note editor works itself: it records, plays and tags it (same ```listen markdown). */
export const ListenBlock = desktopBlock("listen", '{"id":"","status":"idle"}').extend({
  selectable: false,
  addNodeView() {
    // Keep native text selection (the transcript) away from ProseMirror: it must neither see these events nor re-sync the DOM selection.
    const render = ReactNodeViewRenderer(MobileListenNodeView, { stopEvent: () => true });
    return (props) => {
      const view = render(props);
      view.ignoreMutation = () => true;
      return view;
    };
  },
});

/** The widget blocks of the note editor: locked cards for the desktop's, the interactive listen widget. */
export const NoteBlocks = [...DesktopBlocks.filter((b) => b.name !== "listen"), ListenBlock];

/** The widget payloads of a document, counted: what a guarded edit must not lose. A listen block counts by presence only when `loose`. */
function blockCounts(doc: ProseMirrorNode, loose: boolean): Map<string, number> {
  const counts = new Map<string, number>();
  doc.descendants((node) => {
    const name = node.type.name;
    if ((DESKTOP_BLOCKS as readonly string[]).includes(name) || name === "listen") {
      const key = name === "listen" && loose ? "listen" : `${name} ${String(node.attrs.data)}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      return false;
    }
    return !node.isTextblock;
  });
  return counts;
}

/**
 * Refuses any transaction that takes a desktop widget out of the note (Backspace or Delete beside it, cut, paste over,
 * undo): the companion can't confirm a removal the way the desktop's WidgetRemovalGuard does, so it simply keeps them.
 * Unlike the desktop guard it also holds the widget's payload fixed, so it can't be altered either. A listen block can't
 * be removed either, but its payload may change in a transaction flagged `listenUpdate` (a recording or a speaker tag).
 */
export const DesktopBlockGuard = Extension.create({
  name: "desktopBlockGuard",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("desktopBlockGuard"),
        filterTransaction: (tr) => {
          if (!tr.docChanged) return true;
          const loose = tr.getMeta("listenUpdate") === true;
          const before = blockCounts(tr.before, loose);
          if (!before.size) return true;
          const after = blockCounts(tr.doc, loose);
          for (const [key, n] of before) if ((after.get(key) ?? 0) < n) return false;
          return true;
        },
      }),
    ];
  },
});

// ---- Math ----------------------------------------------------------------------------------------------------------------

const INLINE_MATH = /^(\${1,2})(?![\s$])([^$\n]*?[^\s$\\])\1(?!\d)/;
const BLOCK_MATH = /^ {0,3}\$\$[ \t]*\n?([\s\S]+?)\n?[ \t]*\$\$[ \t]*(?:\n+|$)/;

/** Inline math: a mark over its LaTeX, saved as `$…$` (shown as its source while editing). */
export const InlineMath = Mark.create({
  name: "inlineMath",
  priority: 50,
  code: true,
  excludes: "code",
  inclusive: false,
  parseHTML() {
    return [{ tag: "span[data-math-inline]" }];
  },
  renderHTML() {
    return ["span", { class: "note-math-inline", "data-math-inline": "" }, 0];
  },
  markdownTokenName: "inlineMath",
  markdownTokenizer: {
    name: "inlineMath",
    level: "inline",
    start: (src: string) => src.search(/(?<!\\)\$/),
    tokenize(src) {
      const match = INLINE_MATH.exec(src);
      if (!match) return undefined;
      return { type: "inlineMath", raw: match[0], text: match[2] };
    },
  },
  parseMarkdown: (token, h) => h.applyMark("inlineMath", [h.createTextNode(String(token.text ?? ""))]),
  renderMarkdown: (node, h) => `$${h.renderChildren(node)}$`,
});

/** Display math: a block atom holding its LaTeX, saved as `$$…$$`; its LaTeX is edited on the desktop. */
export const BlockMath = Node.create({
  name: "blockMath",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return { latex: { default: "", parseHTML: (element: HTMLElement) => element.getAttribute("data-math-block") ?? "", renderHTML: () => ({}) } };
  },
  parseHTML() {
    return [{ tag: "div[data-math-block]" }];
  },
  renderHTML({ node }) {
    const latex = String(node.attrs.latex ?? "");
    return ["div", { class: "note-math-block", "data-math-block": latex }, `$$\n${latex}\n$$`];
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("div");
      dom.className = "note-math-block";
      dom.contentEditable = "false";
      dom.innerHTML = katex.renderToString(String(node.attrs.latex ?? ""), { displayMode: true, throwOnError: false, output: "html" });
      return { dom };
    };
  },
  markdownTokenName: "blockMath",
  markdownTokenizer: {
    name: "blockMath",
    level: "block",
    start: (src: string) => src.search(/^ {0,3}\$\$/m),
    tokenize(src) {
      const match = BLOCK_MATH.exec(src);
      if (!match) return undefined;
      return { type: "blockMath", raw: match[0], text: match[1].trim() };
    },
  },
  parseMarkdown: (token, h) => h.createNode("blockMath", { latex: String(token.text ?? "") }),
  renderMarkdown: (node) => `$$\n${String(node.attrs?.latex ?? "")}\n$$`,
});

// ---- Links and reference pills --------------------------------------------------------------------------------------------

/** Links that may point at server paths (kept as written rather than stripped), saved as the desktop saves them. */
export const NoteLink = Link.extend({
  renderMarkdown: (node, h) => {
    const href: string = (node.attrs?.href ?? "").replace(/\\(?=[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, "\\\\");
    const title: string = node.attrs?.title ?? "";
    const target = /[\s()<>]/.test(href) ? `<${href}>` : href;
    return `[${h.renderChildren(node)}](${target}${title ? ` "${title}"` : ""})`;
  },
});

const PILL_NAMES: Record<RefKind, string> = { task: "Task", note: "Note", url: "Link" };

/** An inline pill (task, note or web link). Server paths show as inert text; nothing here opens anything. */
export const ReferencePill = Node.create({
  name: "referencePill",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      kind: { default: "url", parseHTML: (el: HTMLElement) => el.getAttribute("data-kind") ?? "url" },
      href: { default: "", parseHTML: (el: HTMLElement) => el.getAttribute("data-href") ?? "" },
      label: { default: "", parseHTML: (el: HTMLElement) => el.textContent ?? "" },
    };
  },
  parseHTML() {
    return [{ tag: "span[data-reference-pill]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const { kind, href, label } = node.attrs as RefPillAttrs;
    const inert = kind === "url" && isServerPath(href);
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-reference-pill": "",
        "data-kind": kind,
        "data-href": href,
        class: inert ? "inert-path" : `reference-pill ${kind}`,
        title: inert ? href : `${PILL_NAMES[kind as RefKind] ?? "Link"}: ${label}`,
      }),
      inert ? href : label || href,
    ];
  },
  renderText: ({ node }) => (node.attrs as RefPillAttrs).label,
  // The same icon and live status tag as the viewer's pills.
  addNodeView() {
    return ReactNodeViewRenderer(MobilePillNodeView, { as: "span" });
  },

  markdownTokenName: "referencePill",
  markdownTokenizer: {
    name: "referencePill",
    level: "inline",
    start: (src: string) => src.indexOf("["),
    tokenize(src) {
      const match = PILL.exec(src);
      if (!match) return undefined;
      const rawTitle = match[3] ? `ref:${match[3]}` : null;
      const href = decodeHref(match[2].trim());
      const kind = refKind(rawTitle, href);
      if (!kind) return undefined;
      return { type: "referencePill", raw: match[0], label: unescapeLabel(match[1]), href, kind };
    },
  },
  parseMarkdown: (token, h) => h.createNode("referencePill", { kind: token.kind, href: token.href, label: token.label }),
  renderMarkdown: (node) => pillMarkdown((node.attrs ?? {}) as RefPillAttrs),
});

export { REF_KINDS };
