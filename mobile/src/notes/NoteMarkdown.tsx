import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import Markdown, { defaultUrlTransform, type Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { Element, Root, Text } from "hast";

import { Expand, Lock } from "../components/icons";
import { blockSummary, isDesktopBlock } from "../lib/desktopBlocks";
import { BARE_SERVER_PATH, decodeServerPath, isServerPath, trimPath } from "../lib/localPaths";
import { apiUrl } from "../lib/platform";
import { isHttpUrl, notePathFromHref, refKind, taskIdFromHref } from "../lib/refs";
import { liftCellColors, NOTE_HTML_SCHEMA } from "./mobileNoteFormatting";
import { MobileListenWidget, parseListen } from "./MobileListenWidget";
import { canToggleChecklistAtOffset } from "./checklist";
import { PillContent } from "./RefPill";
import { useLongPress } from "./useLongPress";

/** A pill's label as plain text (react-markdown hands over React children). */
const labelOf = (children: ReactNode): string => (typeof children === "string" ? children : Array.isArray(children) ? children.map(labelOf).join("") : "");

export type NoteMarkdownHandlers = {
  onOpenTask: (id: number) => void;
  onOpenNote: (path: string) => void;
  onOpenImage: (src: string, alt: string | null) => void;
  /** Task descriptions only: flips the checklist item whose markdown starts at `offset`. Absent = checklists stay inert. */
  onToggleChecklist?: (offset: number, checked: boolean) => void;
  checklistDisabled?: boolean;
};

/** Plain text of some hast nodes, whitespace-normalised and capped. */
function plainText(nodes: HChild[]): string {
  const walk = (n: HChild): string => (n.type === "text" ? n.value : n.type === "element" ? n.children.map(walk).join("") : "");
  return nodes.map(walk).join("").replace(/\s+/g, " ").trim().slice(0, 80);
}

/**
 * react-markdown's URL filter, letting server paths through (a drive letter reads as an unknown protocol) so that they
 * can be shown as text. Nothing here ever turns one into something that can be followed.
 */
function noteUrlTransform(url: string): string {
  if (/^(file|smb):/i.test(url)) return url;
  const decoded = decodeServerPath(url);
  return isServerPath(decoded) ? decoded : defaultUrlTransform(url);
}

/** A server path, as text: selectable and copyable, with no link, role, tab stop or handler. */
export function InertPath({ path }: { path: string }) {
  return <span className="inert-path">{path}</span>;
}

/** After sanitising: bare server paths in running text (outside links and code) become inert spans. */
function inertBarePaths() {
  return (tree: Root) => {
    const visit = (node: Root | Element) => {
      const out: (typeof node.children)[number][] = [];
      for (const child of node.children) {
        if (child.type === "element") {
          if (child.tagName !== "a" && child.tagName !== "code" && child.tagName !== "pre") visit(child);
          out.push(child);
        } else if (child.type === "text" && /[a-z]:[\\/]|\\\\|file:|smb:/i.test(child.value)) {
          let last = 0;
          let matched = false;
          for (const m of child.value.matchAll(BARE_SERVER_PATH)) {
            matched = true;
            const at = m.index ?? 0;
            const path = trimPath(m[0]);
            if (at > last) out.push({ type: "text", value: child.value.slice(last, at) } as Text);
            out.push({ type: "element", tagName: "span", properties: { className: ["inert-path"] }, children: [{ type: "text", value: path }] });
            last = at + path.length;
          }
          if (last < child.value.length) out.push({ type: "text", value: child.value.slice(last) } as Text);
          if (!matched) out.push(child);
        } else out.push(child);
      }
      node.children = out;
    };
    visit(tree);
  };
}


type HChild = Element["children"][number];
const isEl = (n: HChild | undefined, tag?: string): n is Element => !!n && n.type === "element" && (!tag || n.tagName === tag);
const isCheckbox = (n: HChild | undefined): boolean => isEl(n, "input") && n.properties?.type === "checkbox";
const isBlank = (n: HChild) => n.type === "text" && n.value.trim() === "";
const hasClass = (n: Element, c: string) => Array.isArray(n.properties?.className) && (n.properties.className as unknown[]).includes(c);

/** The leading checkbox of an item: a direct child, or the first child of its first paragraph (a loose list). */
function takeCheckbox(li: Element): Element | null {
  const firstIdx = li.children.findIndex((c) => !isBlank(c));
  const first = li.children[firstIdx];
  if (isCheckbox(first)) {
    li.children.splice(firstIdx, 1);
    return first as Element;
  }
  if (isEl(first, "p")) {
    const i = first.children.findIndex((c) => !isBlank(c));
    const cb = first.children[i];
    if (isCheckbox(cb)) {
      first.children.splice(i, 1);
      if (first.children.every(isBlank)) li.children.splice(firstIdx, 1);
      return cb as Element;
    }
  }
  return null;
}

const takesCheckbox = (li: Element): boolean => {
  const first = li.children.find((c) => !isBlank(c));
  return isCheckbox(first) || (isEl(first, "p") && isCheckbox(first.children.find((c) => !isBlank(c))));
};

/** After sanitising: a task item becomes [checkbox, body > (content, nested lists)] so the box always sits beside its text. */
function normalizeTaskLists() {
  return (tree: Root) => {
    const visit = (node: Root | Element) => {
      for (const child of node.children) if (child.type === "element") visit(child);
      if (node.type !== "element" || node.tagName !== "li") return;
      if (!hasClass(node, "task-list-item") && !takesCheckbox(node)) return;
      const input = takeCheckbox(node);
      if (!input) return;
      // Trim the whitespace left at the start of the text that followed the box.
      const lead = node.children.find((c) => !isBlank(c)) ?? node.children[0];
      const target = isEl(lead, "p") ? lead.children[0] : lead;
      if (target && target.type === "text") target.value = target.value.replace(/^\s+/, "");
      const nested = node.children.filter((c) => isEl(c, "ul") || isEl(c, "ol"));
      const own = node.children.filter((c) => !(isEl(c, "ul") || isEl(c, "ol")));
      // Only the blank text at either end goes: a space between inline elements (`**a** *b*`) is content.
      while (own.length && isBlank(own[0])) own.shift();
      while (own.length && isBlank(own[own.length - 1])) own.pop();
      const checked = Boolean(input.properties?.checked);
      const offset = typeof node.position?.start?.offset === "number" ? node.position.start.offset : null;
      const label = plainText(own);
      input.properties = { ...input.properties, ...(offset !== null ? { "data-task-offset": String(offset) } : {}), ...(label ? { "data-task-label": label } : {}) };
      const cls = Array.isArray(node.properties?.className) ? (node.properties.className as string[]) : [];
      node.properties = { ...node.properties, className: cls.includes("task-list-item") ? cls : [...cls, "task-list-item"], "data-checked": checked ? "true" : "false" };
      node.children = [
        input,
        {
          type: "element",
          tagName: "div",
          properties: { className: ["task-list-body"] },
          children: [{ type: "element", tagName: "div", properties: { className: ["task-list-content"] }, children: own }, ...nested],
        },
      ];
    };
    visit(tree);
  };
}

/** A table that scrolls sideways inside its wrapper, with the right-edge fade and hint only while more is hidden. */
function ScrollTable({ children }: { children: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = () => {
    const el = scroller.current;
    if (el) setMore(el.scrollWidth > el.clientWidth + 1 && el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  };
  useLayoutEffect(() => {
    measure();
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);
  return (
    <div className="note-table-wrap" data-testid="table-wrap" data-overflowing={more}>
      <div ref={scroller} className="note-table-scroll" tabIndex={0} role="region" aria-label="Table, scrolls sideways" onScroll={measure}>
        <table>{children}</table>
      </div>
      {more && (
        <>
          <span className="note-table-fade" data-testid="table-fade" aria-hidden="true" />
          <span className="note-table-hint" aria-hidden="true">
            scroll →
          </span>
        </>
      )}
    </div>
  );
}

/** A published note's image: reserved space while it loads, a retry card if it fails, tap to open full screen. */
function NoteImage({ src, alt, onOpen, node: _node, ...rest }: ComponentProps<"img"> & { node?: unknown; onOpen: (src: string, alt: string | null) => void }) {
  const [state, setState] = useState<"loading" | "ok" | "failed">("loading");
  const [nonce, setNonce] = useState(0);
  const url = src ? apiUrl(src) : "";
  if (!src) return null;
  if (isServerPath(src)) return <InertPath path={decodeServerPath(src)} />;
  if (state === "failed")
    return (
      <span className="flex min-h-[72px] items-center gap-3 rounded-xl border border-border-light bg-surface-raised p-3 text-sm text-text-secondary" role="alert">
        <span className="min-w-0 flex-1">The image didn't load{alt ? `: ${alt}` : ""}.</span>
        <button
          type="button"
          className="h-11 flex-none px-3 font-medium text-accent"
          onClick={() => {
            setState("loading");
            setNonce((n) => n + 1);
          }}
        >
          Retry
        </button>
      </span>
    );
  return (
    <button
      type="button"
      onClick={() => onOpen(url, alt ?? null)}
      aria-label={alt ? `Open image: ${alt}` : "Open image"}
      className={`group relative block w-full text-center ${state === "loading" ? "min-h-[160px] animate-shimmer rounded-lg bg-surface-raised" : ""}`}
    >
      <img
        key={nonce}
        src={url}
        alt={alt ?? ""}
        loading="lazy"
        {...rest}
        onLoad={() => setState("ok")}
        onError={() => setState("failed")}
        className={state === "loading" ? "opacity-0" : ""}
      />
      <span className="absolute bottom-2 right-2 flex h-8 w-8 items-center justify-center rounded-lg bg-black/60 text-text-secondary" aria-hidden="true">
        <Expand size={16} />
      </span>
    </button>
  );
}

function DesktopCard({ kind, data }: { kind: string; data: string }) {
  return (
    <div className="desktop-card" data-desktop-block={kind} role="group" aria-label={`${kind} (edit on desktop)`}>
      <span className="lock">
        <Lock size={18} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="kind block">{kind.toUpperCase()}</span>
        <span className="summary block">{blockSummary(kind, data)}</span>
      </span>
      <span className="cap">Edit on desktop</span>
    </div>
  );
}

/** A published task pill: a tap or a 450ms hold opens the task in place. */
function TaskPillButton({ id, href, label, onOpen }: { id: number | null; href: string; label: string; onOpen: (id: number) => void }) {
  const press = useLongPress(id ? () => onOpen(id) : undefined);
  return (
    <button
      type="button"
      {...press.handlers}
      data-longpress=""
      data-pressing={String(press.pressing)}
      onClick={() => {
        if (press.swallowClick()) return;
        if (id) onOpen(id);
      }}
      className="reference-pill task"
    >
      <PillContent kind="task" href={href} label={label} />
    </button>
  );
}

type ChecklistState = { onToggle?: (offset: number, checked: boolean) => void; disabled: boolean; content: string };

function makeComponents(h: NoteMarkdownHandlers, readChecklist: () => ChecklistState): Components {
  return {
    img: (props) => <NoteImage {...props} onOpen={h.onOpenImage} />,
    pre: ({ node, ...props }) => {
      const code = node?.children[0];
      const classes = code?.type === "element" && code.tagName === "code" ? code.properties.className : null;
      if (code?.type === "element" && Array.isArray(classes)) {
        const lang = String(classes.find((c) => String(c).startsWith("language-")) ?? "").slice(9);
        if (lang === "listen") {
          const text = code.children.map((c) => (c.type === "text" ? c.value : "")).join("").trim();
          return <MobileListenWidget data={parseListen(text)} published />;
        }
        if (isDesktopBlock(lang)) {
          const text = code.children.map((c) => (c.type === "text" ? c.value : "")).join("").trim();
          return <DesktopCard kind={lang} data={text} />;
        }
      }
      return <pre {...props} />;
    },
    // Inline code holding a server path is shown as that path, inert.
    code: ({ node: _node, ref: _ref, ...props }) => {
      const text = typeof props.children === "string" ? props.children.trim() : "";
      if (/language-/.test(props.className ?? "") || text.includes("\n") || !isServerPath(text)) return <code {...props} />;
      return <InertPath path={text} />;
    },
    a: ({ node: _node, ref: _ref, href, title, children }) => {
      if (!href) return <>{children}</>;
      const path = decodeServerPath(href);
      if (isServerPath(path)) {
        // The label (if it says something else) stays as plain text; the path itself is inert.
        const label = typeof children === "string" ? children : null;
        return (
          <>
            {label && label !== path && label.trim() !== path ? <>{label} </> : null}
            <InertPath path={path} />
          </>
        );
      }
      const kind = refKind(title, href);
      if (kind === "task") {
        const id = taskIdFromHref(href);
        return <TaskPillButton id={id} href={href} label={labelOf(children)} onOpen={h.onOpenTask} />;
      }
      if (kind === "note") {
        return (
          <button type="button" onClick={() => h.onOpenNote(notePathFromHref(href))} className="reference-pill note">
            <PillContent kind="note" href={href} label={labelOf(children)} />
          </button>
        );
      }
      if (isHttpUrl(href)) {
        return (
          <a href={href} target="_blank" rel="noopener noreferrer" className={kind === "url" ? "reference-pill url" : undefined}>
            {kind === "url" ? <PillContent kind="url" href={href} label={labelOf(children)} /> : children}
          </a>
        );
      }
      if (href.startsWith("#")) return <a href={href}>{children}</a>;
      // Anything else (a relative file, an unknown scheme) is shown but not followed.
      return <span>{children}</span>;
    },
    table: ({ children }) => <ScrollTable>{children}</ScrollTable>,
    input: ({ node: _node, ...props }) => {
      if (props.type !== "checkbox") return <input {...props} />;
      const { onToggle, disabled, content } = readChecklist();
      const raw = (props as Record<string, unknown>)["data-task-offset"];
      const offset = typeof raw === "string" && raw !== "" ? Number(raw) : null;
      const label = ((props as Record<string, unknown>)["data-task-label"] as string | undefined) || "Checklist item";
      if (!onToggle || offset === null || !canToggleChecklistAtOffset(content, offset)) {
        return <input type="checkbox" checked={!!props.checked} readOnly tabIndex={-1} aria-label="Checklist item" onChange={() => {}} onClick={(e) => e.preventDefault()} />;
      }
      if (disabled) {
        return <input type="checkbox" checked={!!props.checked} disabled aria-disabled="true" aria-label={label} className="task-check-interactive task-check-offline" onChange={() => {}} />;
      }
      return (
        <input
          type="checkbox"
          checked={!!props.checked}
          tabIndex={0}
          aria-label={label}
          className="task-check-interactive"
          onChange={(e) => {
            navigator.vibrate?.(8);
            onToggle(offset, e.target.checked);
          }}
        />
      );
    },
  };
}

/** A note's body (or a task description) as the companion shows it: read-only, math rendered, server paths inert. */
export default function NoteMarkdown({ content, handlers, compact }: { content: string; handlers: NoteMarkdownHandlers; compact?: boolean }) {
  const components = useRef<Components | null>(null);
  const latest = useRef(handlers);
  latest.current = handlers;
  const contentRef = useRef(content);
  contentRef.current = content;
  // One stable components object that calls the latest handlers, so React doesn't remount every image on each render.
  if (!components.current) {
    components.current = makeComponents({
      onOpenTask: (id) => latest.current.onOpenTask(id),
      onOpenNote: (p) => latest.current.onOpenNote(p),
      onOpenImage: (s, a) => latest.current.onOpenImage(s, a),
    }, () => ({ onToggle: latest.current.onToggleChecklist, disabled: !!latest.current.checklistDisabled, content: contentRef.current }));
  }
  return (
    <article className={compact ? "note-body note-body-compact" : "note-body"} data-testid="note-body">
      <Markdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeRaw, [rehypeSanitize, NOTE_HTML_SCHEMA], liftCellColors, inertBarePaths, normalizeTaskLists, rehypeKatex]}
        components={components.current}
        urlTransform={noteUrlTransform}
      >
        {content}
      </Markdown>
    </article>
  );
}
