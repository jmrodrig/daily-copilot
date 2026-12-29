import type { Editor } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";

import { downscaleImage, fetchUrlMetadata, isNetworkError, message, uploadImage } from "../lib/api";
import { isServerPath } from "../lib/localPaths";
import { uploads } from "./uploads";

/**
 * Behaviour the note editor and the compact editor (task descriptions and comments) share: a pasted web address becomes
 * a link pill, and a photo becomes an upload chip that turns into the picture once it is on the server.
 */

/** A pasted web address becomes a link pill (never a server path); its label is swapped for the page title when known. */
export function pasteWebUrl(getEditor: () => Editor | null) {
  return (view: EditorView, event: ClipboardEvent): boolean => {
    const text = event.clipboardData?.getData("text/plain")?.trim() ?? "";
    const live = getEditor();
    if (!live || !/^https?:\/\/[^\s<>"]+$/i.test(text) || isServerPath(text)) return false;
    const { $from, from, to } = view.state.selection;
    if ($from.parent.type.spec.code || $from.marks().some((m) => m.type.spec.code)) return false;
    event.preventDefault();
    const custom = from !== to ? view.state.doc.textBetween(from, to, " ").trim() : "";
    live
      .chain()
      .focus()
      .insertContent([{ type: "referencePill", attrs: { kind: "url", href: text, label: custom || text } }, { type: "text", text: " " }])
      .run();
    if (!custom) {
      void fetchUrlMetadata(text).then((title) => {
        if (!title || live.isDestroyed) return;
        const { state } = live.view;
        const tr = state.tr;
        state.doc.descendants((node, pos) => {
          if (node.type.name === "referencePill" && node.attrs.kind === "url" && node.attrs.href === text && node.attrs.label === text) {
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, label: title });
          }
        });
        if (tr.docChanged) live.view.dispatch(tr.setMeta("addToHistory", false));
      });
    }
    return true;
  };
}

let uid = 0;

/** Puts an upload chip at the caret, uploads the photo (shrunk first) and swaps the chip for the image. */
export function startImageUpload(editor: Editor, spaceId: number, file: File) {
  const id = `up${++uid}`;
  const controller = { abort: new AbortController() };
  const run = async () => {
    controller.abort = new AbortController();
    uploads.patch(id, { status: "uploading", progress: 0, error: undefined });
    try {
      const small = await downscaleImage(file);
      const res = await uploadImage(spaceId, small, { signal: controller.abort.signal, onProgress: (p) => uploads.patch(id, { progress: p }) });
      if (editor.isDestroyed) return;
      let at = -1;
      let size = 0;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "uploadChip" && node.attrs.id === id) {
          at = pos;
          size = node.nodeSize;
        }
      });
      uploads.delete(id);
      if (at >= 0) {
        editor
          .chain()
          .insertContentAt({ from: at, to: at + size }, { type: "paragraph", content: [{ type: "image", attrs: { src: res.url, alt: file.name.replace(/\.\w+$/, "") } }] })
          .run();
      }
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return;
      uploads.patch(id, { status: "failed", error: isNetworkError(err) ? "offline" : message(err) });
    }
  };
  const remove = () => {
    controller.abort.abort();
    uploads.delete(id);
    if (editor.isDestroyed) return;
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === "uploadChip" && node.attrs.id === id) {
        editor.chain().deleteRange({ from: pos, to: pos + node.nodeSize }).run();
        return false;
      }
      return true;
    });
  };
  uploads.set({ id, name: file.name, progress: 0, status: "uploading", cancel: remove, retry: () => void run() });
  editor.chain().focus().insertContent({ type: "uploadChip", attrs: { id } }).run();
  void run();
}
