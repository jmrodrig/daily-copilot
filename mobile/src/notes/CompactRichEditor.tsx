import type { Editor } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import { Color } from "@tiptap/extension-text-style";
import { Markdown } from "@tiptap/markdown";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";

import { isServerPath } from "../lib/localPaths";
import { Send } from "../components/icons";
import EditorToolbar, { type SubmitAction } from "./EditorToolbar";
import { pasteWebUrl, startImageUpload } from "./editorShared";
import {
  AlignedBlocks,
  AlignedHeading,
  AlignedParagraph,
  BlockMath,
  ColoredTable,
  ColoredTableCell,
  ColoredTableHeader,
  ColoredTextStyle,
  DesktopBlockGuard,
  DesktopBlocks,
  InlineMath,
  NoteLink,
  ReferencePill,
  SizedImage,
} from "./mobileNoteFormatting";
import { UploadChip } from "./uploads";

export type CompactHandle = { clear: () => void; focus: () => void };

type Props = {
  spaceId: number;
  /** The markdown it starts with. Change `key` to start over with another. */
  value?: string;
  onChange: (markdown: string) => void;
  /** The accessible name of the text box. */
  label: string;
  placeholder?: string;
  /** How tall the box is: a one-line comment, an edit of one, or a task description. */
  size: "comment" | "edit" | "description";
  /** `focus`: the formatting toolbar shows only while the box is focused or has text (a composer that rests as one line). */
  toolbar?: "always" | "focus";
  disabled?: boolean;
  autoFocus?: boolean;
  /** Comments have no headings: no Text style button. */
  hideHeading?: boolean;
  /** A Post action folded into the formatting bar (and, at rest, a quiet Send icon at the box's right edge). */
  submitAction?: SubmitAction;
};

/**
 * A small version of the note editor for text that lives inside a sheet: a task's description, a comment, a status-change
 * comment. The same TipTap, markdown and pills as the note editor, so what is written here reads the same on the desktop;
 * the formatting toolbar sits inside the card. It is never inside a `<form>` (the toolbar's web-link box is one).
 */
const CompactRichEditor = forwardRef<CompactHandle, Props>(function CompactRichEditor(
  { spaceId, value = "", onChange, label, placeholder, size, toolbar = "always", disabled = false, autoFocus = false, hideHeading = false, submitAction },
  ref,
) {
  const editorRef = useRef<Editor | null>(null);
  const change = useRef(onChange);
  change.current = onChange;
  const [empty, setEmpty] = useState(!value.trim());
  const [within, setWithin] = useState(false);
  const leave = useRef<ReturnType<typeof setTimeout>>();

  const extensions = useMemo(
    () => [
      StarterKit.configure({ link: false, paragraph: false, heading: false }),
      NoteLink.configure({ openOnClick: false, protocols: ["file"], isAllowedUri: (url, { defaultValidate }) => isServerPath(url) || defaultValidate(url) }),
      AlignedParagraph,
      AlignedHeading,
      AlignedBlocks,
      TextAlign.configure({ types: ["heading", "paragraph"], alignments: ["left", "center", "right"] }),
      ColoredTextStyle,
      Color,
      TaskList,
      TaskItem.configure({ nested: true }),
      // Desktop tables keep their shape: cell text is editable, rows and columns are not.
      TableKit.configure({ table: false, tableCell: false, tableHeader: false }),
      ColoredTable.configure({ resizable: false }),
      ColoredTableCell,
      ColoredTableHeader,
      SizedImage.configure({ inline: true, allowBase64: false }),
      ...DesktopBlocks,
      DesktopBlockGuard,
      InlineMath,
      BlockMath,
      Markdown,
      ReferencePill,
      UploadChip,
    ],
    [],
  );

  const editor = useEditor({
    extensions,
    content: value,
    contentType: "markdown",
    editable: !disabled,
    editorProps: {
      attributes: {
        class: "note-body compact-body",
        role: "textbox",
        "aria-multiline": "true",
        "aria-label": label,
        "aria-disabled": String(disabled),
        spellcheck: "true",
        autocapitalize: "sentences",
        enterkeyhint: "enter",
      },
      handlePaste: pasteWebUrl(() => editorRef.current),
    },
    // Only a real change to the document counts (not selection, focus or a decoration).
    onUpdate: ({ editor: e, transaction, appendedTransactions }) => {
      setEmpty(e.isEmpty);
      if (!transaction.docChanged && !appendedTransactions.some((tr) => tr.docChanged)) return;
      change.current(e.isEmpty ? "" : e.getMarkdown());
    },
    onCreate: ({ editor: e }) => {
      setEmpty(e.isEmpty);
      if (autoFocus) e.commands.focus("end");
    },
  });
  editorRef.current = editor;

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
    editor.view.dom.setAttribute("aria-disabled", String(disabled));
  }, [editor, disabled]);

  useImperativeHandle(
    ref,
    () => ({
      clear: () => {
        editorRef.current?.commands.clearContent(true);
        setEmpty(true);
      },
      focus: () => void editorRef.current?.commands.focus("end"),
    }),
    [],
  );
  useEffect(() => () => clearTimeout(leave.current), []);

  const showToolbar = !!editor && !disabled && (toolbar === "always" || within || !empty);
  return (
    <div
      className="compact-editor"
      data-size={size}
      data-testid="compact-editor"
      // Focus moving into the toolbar's own popovers (a search box) is still "inside": hide only if it stays out.
      onFocus={() => {
        clearTimeout(leave.current);
        setWithin(true);
      }}
      onBlur={() => {
        clearTimeout(leave.current);
        leave.current = setTimeout(() => setWithin(false), 150);
      }}
    >
      <div className={`compact-scroll ${!showToolbar && submitAction ? "pr-12" : ""}`}>
        {empty && placeholder && (
          <span className="compact-placeholder" aria-hidden="true">
            {placeholder}
          </span>
        )}
        <EditorContent editor={editor} />
      </div>
      {!showToolbar && submitAction && (
        <span className="pointer-events-none absolute bottom-0 right-0 flex h-11 w-11 items-center justify-center text-text-muted opacity-50" aria-hidden="true" data-testid="resting-send">
          <Send size={20} />
        </span>
      )}
      {showToolbar && editor && (
        <EditorToolbar embedded editor={editor} spaceId={spaceId} onFiles={(files) => files.forEach((f) => startImageUpload(editor, spaceId, f))} hideHeading={hideHeading} submitAction={submitAction} />
      )}
    </div>
  );
});

export default CompactRichEditor;
