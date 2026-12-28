import { useEffect, useState } from "react";

import { getJson } from "./api";
import type { Person } from "./types";

/** The space's People directory (`GET /api/people`), reloaded when the space changes. */
export function usePeople(spaceId: number): { people: Person[]; me: Person | null } {
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => {
    let live = true;
    setPeople([]);
    getJson<Person[]>(`/api/people?space_id=${spaceId}`)
      .then((list) => live && setPeople(list))
      .catch(() => live && setPeople([]));
    return () => {
      live = false;
    };
  }, [spaceId]);
  return { people, me: people.find((p) => p.is_me) ?? null };
}

export const initials = (name: string) => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[words.length - 1][0]).toUpperCase();
};
