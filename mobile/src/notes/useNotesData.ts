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

/** Per-space expanded folders, persisted. Without a saved choice the project roots start open. */
export function useExpanded(spaceId: number, projectRoots: string[]) {
  const key = `copilot.mobile.expanded.${spaceId}`;
  const [saved, setSaved] = useState<string[] | null>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as string[]) : null;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      setSaved(raw ? (JSON.parse(raw) as string[]) : null);
    } catch {
      setSaved(null);
    }
  }, [key]);
  const expanded = new Set(saved ?? projectRoots);
  const toggle = (path: string) => {
    const next = new Set(expanded);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    const list = [...next];
    localStorage.setItem(key, JSON.stringify(list));
    setSaved(list);
  };
  const expand = (path: string) => {
    if (expanded.has(path)) return;
    toggle(path);
  };
  return { expanded, toggle, expand };
}

/** All notes under a folder (recursive). */
export function countNotes(folder: FolderNode): number {
  return folder.notes.length + folder.folders.reduce((n, f) => n + countNotes(f), 0);
}
