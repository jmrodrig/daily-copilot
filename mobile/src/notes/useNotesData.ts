import { useCallback, useEffect, useRef, useState } from "react";

import { getJson } from "../lib/api";
import type { FolderNode, NoteRecent, TreeResponse } from "../lib/types";

/**
 * The space's tree and recent notes. Both stay on screen (as last loaded) when a refresh fails, so a dropped connection
 * shows cached notes rather than an empty app. `reload` is called after a change, on tab focus and when `version` changes.
 */
export function useNotesData(spaceId: number, version: number) {
  const [tree, setTree] = useState<TreeResponse | null>(null);
  const [recent, setRecent] = useState<NoteRecent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const id = ++seq.current;
    try {
      const [t, r] = await Promise.all([
        getJson<TreeResponse>(`/api/tree?space_id=${spaceId}`),
        getJson<NoteRecent[]>(`/api/notes/recent?space_id=${spaceId}`),
      ]);
      if (id !== seq.current) return;
      setTree(t);
      setRecent(r);
      setError(null);
    } catch (err) {
      if (id === seq.current) setError((err as Error).message);
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [spaceId]);

  // A different space starts from nothing, not another space's notes.
  useEffect(() => {
    setTree(null);
    setRecent(null);
    setLoading(true);
  }, [spaceId]);

  useEffect(() => {
    void reload();
  }, [reload, version]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") void reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload]);

  return { tree, recent, error, loading, reload };
}

/** The folder the Notes tree is showing, per space, persisted. "" is the top level. */
export function useCurrentFolder(spaceId: number) {
  const key = `copilot.mobile.folder.${spaceId}`;
  const read = () => {
    try {
      return localStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  };
  const [path, setPath] = useState(read);
  useEffect(() => {
    setPath(read());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const set = (next: string) => {
    try {
      localStorage.setItem(key, next);
    } catch {
      /* private mode: the choice just lasts this session */
    }
    setPath(next);
  };
  return [path, set] as const;
}

/**
 * Walks `path` down from `root`. A folder that was deleted, renamed or moved falls back to the deepest ancestor that
 * still exists. `crumbs` runs from the first level down to `current`; `project` is the nearest project folder among them.
 */
export function resolveFolder(root: FolderNode, path: string): { current: FolderNode; crumbs: FolderNode[]; project: string | null } {
  const crumbs: FolderNode[] = [];
  let current = root;
  for (const part of path.split("/").filter(Boolean)) {
    const next = current.folders.find((f) => f.name === part);
    if (!next) break;
    crumbs.push(next);
    current = next;
  }
  const project = [...crumbs].reverse().find((c) => c.is_project)?.name ?? null;
  return { current, crumbs, project };
}

/** All notes under a folder (recursive). */
export function countNotes(folder: FolderNode): number {
  return folder.notes.length + folder.folders.reduce((n, f) => n + countNotes(f), 0);
}
