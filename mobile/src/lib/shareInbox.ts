/**
 * The Web Share Target's inbox. The service worker (src/sw.ts) receives the OS share (a multipart POST to /m/share), parks it
 * here and redirects to /m/?share=<id>; the app takes it out and shows the share sheet. No dependencies: it runs in both the
 * worker and the page.
 */
export const SHARE_DB = "copilot-share-inbox";
export const SHARE_STORE = "items";

export type SharedFile = { name: string; type: string; size: number; blob: Blob };
export type SharedPayload = { id: string; createdAt: number; title?: string; text?: string; url?: string; files: SharedFile[] };

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(SHARE_STORE)) req.result.createObjectStore(SHARE_STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Stores a share and returns its id. */
export async function putSharedPayload(payload: Omit<SharedPayload, "id" | "createdAt"> & { id?: string; createdAt?: number }): Promise<string> {
  const id = payload.id ?? newId();
  const db = await open();
  try {
    const tx = db.transaction(SHARE_STORE, "readwrite");
    tx.objectStore(SHARE_STORE).put({ ...payload, id, createdAt: payload.createdAt ?? Date.now() });
    await done(tx);
  } finally {
    db.close();
  }
  return id;
}

/** Reads a share and deletes it, so reloading the page does not replay it. Null when it is gone. */
export async function takeSharedPayload(id: string): Promise<SharedPayload | null> {
  const db = await open();
  try {
    const tx = db.transaction(SHARE_STORE, "readwrite");
    const store = tx.objectStore(SHARE_STORE);
    const found = await new Promise<SharedPayload | null>((resolve, reject) => {
      const req = store.get(id);
      req.onsuccess = () => resolve((req.result as SharedPayload | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    if (found) store.delete(id);
    await done(tx);
    return found;
  } finally {
    db.close();
  }
}

/** The query keys a share can arrive in, so the app can strip them once consumed. */
export const SHARE_PARAMS = ["share", "url", "share_url", "title", "text"];

export type ShareParams = { shareId: string | null; title?: string; text?: string; url?: string };

/**
 * What a `?…` query holds: `?share=<id>` (the service worker's redirect), or plain GET params (`?url=`, `?share_url=`,
 * `?title=`, `?text=`) as a GET-style share target or a hand-typed address would give.
 */
export function parseShareUrlParams(search: string): ShareParams | null {
  const q = new URLSearchParams(search);
  const shareId = q.get("share");
  const url = q.get("url") || q.get("share_url") || undefined;
  const title = q.get("title") || undefined;
  const text = q.get("text") || undefined;
  if (!shareId && !url && !title && !text) return null;
  return { shareId, title, text, url };
}

/** The same query with every share key removed ("" when nothing else is left). */
export function withoutShareParams(search: string): string {
  const q = new URLSearchParams(search);
  for (const key of SHARE_PARAMS) q.delete(key);
  const rest = q.toString();
  return rest ? `?${rest}` : "";
}

/** A payload built from plain GET params. */
export const payloadFromParams = (p: ShareParams): SharedPayload => ({ id: newId(), createdAt: Date.now(), title: p.title, text: p.text, url: p.url, files: [] });
