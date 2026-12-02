import { createContext, useContext, useRef, useState, type ComponentProps, type ReactNode } from "react";
import Markdown, { defaultUrlTransform, type Components } from "react-markdown";
import { Link, useSearchParams } from "react-router-dom";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import "katex/dist/katex.min.css";

import { isLocalHref, openLocalFile } from "../lib/localFiles";
import { notePath, useSpace } from "../lib/space";
import { taskIdFromHref, useTaskPanel } from "../lib/tasks";
import { IllustrationBlockView } from "./IllustrationWidget";
import ListenWidget from "./ListenWidget";
import MediaLightbox, { ExpandButton, isPdfUrl, MarkupOverlay } from "./MediaLightbox";
import { NOTE_HTML_SCHEMA, copyCleanSelection, layoutMedia, liftCellColors } from "./noteFormatting";
import { PdfBlockView } from "./PdfWidget";
import { AssigneeTag, PillIcon, refKind, StatusTag, useTaskInfo } from "./referencePill";
import { SpreadsheetBlockView, SpreadsheetModal } from "./SpreadsheetWidget";
import { isSpreadsheetFile } from "./spreadsheet";
import { WhiteboardFrame } from "./WhiteboardWidget";

/**
 * The space a note's links (note and task pills) resolve against, when it's rendered away from its note page (a task
 * comment in the task panel): else the `?space=` of the page, or the active space.
 */
const MarkdownSpaceContext = createContext<number | undefined>(undefined);

/** The space a rendered note's links resolve against (see MarkdownSpaceContext). */
function useMarkdownSpaceId(): number {
  const contextSpaceId = useContext(MarkdownSpaceContext);
  const [params] = useSearchParams();
  const { spaceId: activeSpaceId } = useSpace();
  return contextSpaceId ?? Number(params.get("space") ?? activeSpaceId);
}

/** Whether markdown is rendered compact (a task comment), for the widgets in it. */
const MarkdownCompactContext = createContext(false);

/**
 * A note's body as the read-only page shows it (and, as a `preview`, the version history: its widgets only show). A
 * `compact` one is set smaller and tighter, for a narrow pane (task comments); `spaceId` is the space its links resolve
 * against, when it isn't the page's.
 */
export default function NoteMarkdown({
  content,
  preview = false,
  compact = false,
  spaceId,
}: {
  content: string;
  preview?: boolean;
  compact?: boolean;
  spaceId?: number;
}) {
  const markdown = (
    // Inline HTML carries text and cell colors, alignment and image and table sizes; anything else in it is stripped.
    <Markdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeRaw, [rehypeSanitize, NOTE_HTML_SCHEMA], liftCellColors, layoutMedia, rehypeKatex]}
      components={preview ? PREVIEW_COMPONENTS : NOTE_COMPONENTS}
      urlTransform={noteUrlTransform}
    >
      {content}
    </Markdown>
  );
  return (
    <MarkdownSpaceContext.Provider value={spaceId}>
      <MarkdownCompactContext.Provider value={compact}>
        {compact ? (
          <div className="note-body note-body-compact markdown text-[14px] leading-relaxed text-text-secondary" onCopy={copyCleanSelection}>
            {markdown}
          </div>
        ) : (
          <article className="note-body markdown text-[16px] leading-relaxed text-text-secondary" onCopy={copyCleanSelection}>
            {markdown}
          </article>
        )}
      </MarkdownCompactContext.Provider>
    </MarkdownSpaceContext.Provider>
  );
}

/** An embedded PDF in the read-only note, compact in a compact one. */
function ReadOnlyPdf({ value }: { value: string }) {
  const compact = useContext(MarkdownCompactContext);
  return <PdfBlockView value={value} editable={false} compact={compact} />;
}

/** A technical illustration in the read-only note, honoring its saved layout width/height/chrome. */
function ReadOnlyIllustration({ value }: { value: string }) {
  const compact = useContext(MarkdownCompactContext);
  return <IllustrationBlockView value={value} editable={false} compact={compact} />;
}

/** An embedded whiteboard in the read-only note, honoring its saved layout width & height. */
function ReadOnlyWhiteboard({ value }: { value: string }) {
  const compact = useContext(MarkdownCompactContext);
  return <WhiteboardFrame value={value} editable={false} compact={compact} />;
}

/**
 * A published note's image, in a box laid out as the image would be (taking its `note-media` class and width) with
 * its markup over it and an expand button on hover. Clicking it opens it fullscreen, read-only.
 */
function NoteImage({ node: _node, className, style, src, alt, title, ...props }: ComponentProps<"img"> & { node?: unknown }) {
  const [expanded, setExpanded] = useState(false);
  // Counted up as the lightbox closes, so the markup's loaded again.
  const [opened, setOpened] = useState(0);
  if (!src) return <img alt={alt} title={title} {...props} />;
  return (
    <span className={`note-figure group ${className ?? ""}`} style={style}>
      <img src={src} alt={alt ?? ""} title={title} {...props} onClick={() => setExpanded(true)} className="cursor-zoom-in" />
      <MarkupOverlay src={src} version={opened} />
      <ExpandButton onClick={() => setExpanded(true)} />
      {title && <span className="mt-1.5 block text-center text-[14px] italic text-text-secondary">{title}</span>}
      {expanded && (
        <MediaLightbox
          src={src}
          alt={alt}
          title={title}
          onClose={() => {
            setExpanded(false);
            setOpened((n) => n + 1);
          }}
        />
      )}
    </span>
  );
}

/**
 * react-markdown's URL filter, letting links to local files and folders through (a drive letter reads as an unknown
 * protocol). The parser percent-encodes a link's destination, so a drive or UNC path is decoded back to the path itself
 * (`O:%5CMy%20Files` to `O:\My Files`) for openLocalFile; a `file:` URL stays a URL. A UNC path saved as is (a pill's,
 * see referencePill) has its leading `\\` read as an escaped backslash, so it comes as `\server\share\…`: its second
 * backslash is put back.
 */
function noteUrlTransform(url: string): string {
  if (/^file:/i.test(url)) return url;
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    // A stray `%`: leave it be.
  }
  if (/^\\(?=[^\\/\s]+[\\/])/.test(decoded)) decoded = `\\${decoded}`;
  return isLocalHref(decoded) ? decoded : defaultUrlTransform(url);
}

/**
 * A code block as the read-only note shows it: a ```whiteboard block (see noteFormatting) as its board, read-only, a
 * ```spreadsheet block as its grid (a window onto a workbook file, or an embedded spreadsheet), read-only, a ```pdf
 * block as its inline viewer, read-only, a ```listen block as its widget (which can record and tag speakers here too: the backend saves those into the note,
 * see ListenWidget), unless `interactive` is false; any other code block as code.
 */
function notePre(interactive: boolean): Components["pre"] {
  return ({ node, ...props }) => {
    const code = node?.children[0];
    const classes = code?.type === "element" && code.tagName === "code" ? code.properties.className : null;
    const fence = (lang: string) => code?.type === "element" && Array.isArray(classes) && classes.includes(`language-${lang}`);
    const text = () =>
      code?.type === "element" ? code.children.map((child) => (child.type === "text" ? child.value : "")).join("").trim() : "";
    if (fence("whiteboard")) return <ReadOnlyWhiteboard value={text()} />;
    if (fence("spreadsheet")) return <SpreadsheetBlockView value={text()} editable={false} />;
    if (fence("pdf")) return <ReadOnlyPdf value={text()} />;
    if (fence("listen")) return <ListenWidget value={text()} interactive={interactive} />;
    if (fence("illustration")) return <ReadOnlyIllustration value={text()} />;
    return <pre {...props} />;
  };
}

const NOTE_COMPONENTS: Components = {
  img: NoteImage,
  pre: notePre(true),
  // Inline code holding a local path, as the chat cites files (`\\server\share\…`, `Y:\…`), opens the file too.
  code: ({ node: _node, ref: _ref, ...props }) => {
    const text = typeof props.children === "string" ? props.children.trim() : "";
    if (/language-/.test(props.className ?? "") || text.includes("\n") || !isLocalHref(text)) return <code {...props} />;
    return (
      <code
        {...props}
        role="link"
        tabIndex={0}
        title={`Open ${text}`}
        className="cursor-pointer hover:border-accent hover:text-accent"
        onClick={() => void openLocalFile(text)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void openLocalFile(text);
        }}
      />
    );
  },
  a: ({ node: _node, ref, ...props }) => {
    // A task or note pill opens in the app, a URL pill in a new tab (see referencePill), and a link to a local file or
    // folder, pill or plain, through the backend: the browser won't open a local path from a web page.
    const spaceId = useMarkdownSpaceId();
    const kind = refKind(props.title, props.href);
    if (isLocalHref(props.href) && (!kind || kind === "url")) return <LocalFileLink href={props.href}>{props.children}</LocalFileLink>;
    if (kind === "task" && props.href) return <TaskPillLink href={props.href}>{props.children}</TaskPillLink>;
    if (kind === "note" && props.href) {
      let noteRelPath = props.href;
      try {
        noteRelPath = decodeURIComponent(props.href);
      } catch {
        // ignore
      }
      const target = props.href.startsWith("/note?") ? props.href : notePath(spaceId, noteRelPath);
      return (
        <Link to={target} className="reference-pill note">
          <PillIcon kind="note" />
          <span className="reference-pill-label">{props.children}</span>
        </Link>
      );
    }
    if (kind && kind !== "url" && props.href)
      return (
        <Link to={props.href} className={`reference-pill ${kind}`}>
          <PillIcon kind={kind} />
          <span className="reference-pill-label">{props.children}</span>
        </Link>
      );
    if (kind)
      return (
        <a href={props.href} title={props.href} target="_blank" rel="noopener noreferrer" className="reference-pill url">
          <PillIcon kind="url" />
          <span className="reference-pill-label">{props.children}</span>
        </a>
      );
    if (props.href?.includes("/api/notes/image/") && isPdfUrl(props.href)) return <PdfLink href={props.href}>{props.children}</PdfLink>;
    if (props.href?.includes("/api/notes/image/") && isSpreadsheetFile(props.href))
      return <SpreadsheetLink href={props.href}>{props.children}</SpreadsheetLink>;
    return <a {...props} target={props.href?.startsWith("#") ? undefined : "_blank"} rel="noopener noreferrer" />;
  },
};

const PREVIEW_COMPONENTS: Components = { ...NOTE_COMPONENTS, pre: notePre(false) };

/** A link to a local file or folder in the read-only note, shown as a pill: opens it on click (see openLocalFile). */
function LocalFileLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      title={href}
      className="reference-pill url"
      onClick={(e) => {
        e.preventDefault();
        void openLocalFile(href);
      }}
    >
      <PillIcon kind="url" href={href} />
      <span className="reference-pill-label">{children}</span>
    </a>
  );
}

/** A PDF attached to the read-only note: its pill opens it in the lightbox, read-only. */
function PdfLink({ href, children }: { href: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLAnchorElement>(null);
  return (
    <>
      <a
        ref={ref}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          // Ctrl/Cmd-click still opens it in a new tab.
          if (e.ctrlKey || e.metaKey || e.shiftKey) return;
          e.preventDefault();
          setOpen(true);
        }}
      >
        {children}
      </a>
      {open && <MediaLightbox src={href} title={ref.current?.textContent || null} onClose={() => setOpen(false)} />}
    </>
  );
}

/** A spreadsheet attached to the read-only note: its link opens it in full view, read-only. */
function SpreadsheetLink({ href, children }: { href: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLAnchorElement>(null);
  return (
    <>
      <a
        ref={ref}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => {
          // Ctrl/Cmd-click still downloads it.
          if (e.ctrlKey || e.metaKey || e.shiftKey) return;
          e.preventDefault();
          setOpen(true);
        }}
      >
        {children}
      </a>
      {open && <SpreadsheetModal src={href} title={ref.current?.textContent || null} editable={false} onClose={() => setOpen(false)} />}
    </>
  );
}

/** A task pill in the read-only note: opens the task in the side panel, staying on the note. */
function TaskPillLink({ href, children }: { href: string; children: ReactNode }) {
  const { openTask } = useTaskPanel();
  const taskId = taskIdFromHref(href);
  const taskInfo = useTaskInfo(taskId);
  const status = taskInfo?.status ?? null;
  const assignee = taskInfo?.assignee ?? null;
  return (
    <Link
      to={href}
      className="reference-pill task"
      onClick={(e) => {
        // Ctrl/Cmd-click still opens the backlog in a new tab.
        if (taskId === null || e.ctrlKey || e.metaKey || e.shiftKey) return;
        e.preventDefault();
        openTask(taskId);
      }}
    >
      <PillIcon kind="task" />
      <span className="reference-pill-label">
        {status && <StatusTag status={status} />}
        {children}
        {assignee && <AssigneeTag assignee={assignee} />}
      </span>
    </Link>
  );
}
