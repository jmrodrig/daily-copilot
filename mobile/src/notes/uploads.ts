import { Node } from "@tiptap/core";

/**
 * Photos being uploaded show as a placeholder block with progress, Cancel and Retry; it holds no content and is never
 * written to markdown, so a save during an upload simply leaves it out.
 */
export type UploadEntry = {
  id: string;
  name: string;
  progress: number;
  status: "uploading" | "failed";
  error?: string;
  cancel: () => void;
  retry: () => void;
};

const entries = new Map<string, UploadEntry>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

export const uploads = {
  get: (id: string) => entries.get(id),
  set(entry: UploadEntry) {
    entries.set(entry.id, entry);
    notify();
  },
  patch(id: string, patch: Partial<UploadEntry>) {
    const cur = entries.get(id);
    if (cur) {
      entries.set(id, { ...cur, ...patch });
      notify();
    }
  },
  delete(id: string) {
    entries.delete(id);
    notify();
  },
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  },
  /** Whether any upload is still running or waiting for a retry. */
  pending: () => entries.size > 0,
};

export const UploadChip = Node.create({
  name: "uploadChip",
  group: "block",
  atom: true,
  selectable: false,
  draggable: false,
  addAttributes() {
    return { id: { default: "" } };
  },
  parseHTML() {
    return [{ tag: "div[data-upload-chip]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", { ...HTMLAttributes, "data-upload-chip": "" }];
  },
  // Never saved.
  renderMarkdown: () => "",
  addNodeView() {
    return ({ node }) => {
      const id = String(node.attrs.id);
      const dom = document.createElement("div");
      dom.className = "upload-chip";
      dom.contentEditable = "false";
      dom.setAttribute("data-testid", "upload-chip");
      const label = document.createElement("div");
      label.style.cssText = "min-width:0;flex:1";
      const name = document.createElement("div");
      name.style.cssText = "font-size:14px;line-height:20px;color:#e8eef1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap";
      const meta = document.createElement("div");
      meta.style.cssText = "font:400 12px/16px 'IBM Plex Mono',monospace;color:#97a5ae";
      const bar = document.createElement("div");
      bar.style.cssText = "height:4px;border-radius:2px;background:#25323b;margin-top:6px;overflow:hidden";
      const fill = document.createElement("div");
      fill.style.cssText = "height:100%;background:#f2b544;width:0";
      bar.append(fill);
      label.append(name, meta, bar);
      const button = (text: string, onClick: () => void) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = text;
        b.style.cssText = "min-width:44px;height:44px;padding:0 10px;color:#f2b544;font-size:14px;font-weight:500";
        b.addEventListener("click", onClick);
        return b;
      };
      const cancel = button("Cancel", () => uploads.get(id)?.cancel());
      const retry = button("Retry", () => uploads.get(id)?.retry());
      dom.append(label, retry, cancel);
      const paint = () => {
        const e = uploads.get(id);
        if (!e) return;
        name.textContent = e.name;
        const failed = e.status === "failed";
        meta.textContent = failed ? `Upload failed${e.error ? ` · ${e.error}` : ""}` : `Uploading ${Math.round(e.progress * 100)}%`;
        meta.style.color = failed ? "#ef6461" : "#97a5ae";
        fill.style.width = `${Math.round(e.progress * 100)}%`;
        bar.style.display = failed ? "none" : "block";
        retry.style.display = failed ? "block" : "none";
      };
      paint();
      const off = uploads.subscribe(paint);
      return { dom, stopEvent: () => true, ignoreMutation: () => true, destroy: off };
    };
  },
});
