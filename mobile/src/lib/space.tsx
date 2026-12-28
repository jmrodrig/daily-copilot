import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { getJson } from "./api";
import type { ProjectOption, Space } from "./types";

const KEY = "copilot.mobile.space";

type SpaceContextValue = {
  spaces: Space[];
  space: Space | null;
  spaceId: number;
  setSpaceId: (id: number) => void;
  projects: ProjectOption[];
  loading: boolean;
  error: string | null;
  reload: () => void;
};

const SpaceContext = createContext<SpaceContextValue | null>(null);

export function SpaceProvider({ children }: { children: ReactNode }) {
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [spaceId, setSpaceIdState] = useState<number>(() => Number(localStorage.getItem(KEY)) || 1);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let live = true;
    setLoading(true);
    getJson<Space[]>("/api/spaces")
      .then((list) => {
        if (!live) return;
        setSpaces(list);
        setError(null);
        setSpaceIdState((current) => (list.some((s) => s.id === current) ? current : (list[0]?.id ?? 1)));
      })
      .catch((err: Error) => live && setError(err.message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [nonce]);

  useEffect(() => {
    let live = true;
    getJson<ProjectOption[]>(`/api/projects?space_id=${spaceId}`)
      .then((list) => live && setProjects(list))
      .catch(() => live && setProjects([]));
    return () => {
      live = false;
    };
  }, [spaceId, nonce]);

  const setSpaceId = useCallback((id: number) => {
    localStorage.setItem(KEY, String(id));
    setSpaceIdState(id);
  }, []);
  const reload = useCallback(() => setNonce((n) => n + 1), []);

  const value = useMemo<SpaceContextValue>(
    () => ({ spaces, space: spaces.find((s) => s.id === spaceId) ?? null, spaceId, setSpaceId, projects, loading, error, reload }),
    [spaces, spaceId, setSpaceId, projects, loading, error, reload],
  );
  return <SpaceContext.Provider value={value}>{children}</SpaceContext.Provider>;
}

export function useSpace(): SpaceContextValue {
  const ctx = useContext(SpaceContext);
  if (!ctx) throw new Error("useSpace outside SpaceProvider");
  return ctx;
}
