import { useEffect, useState } from "react";
import type { CountryId, Medicine } from "../../shared/schema";
import { medicine } from "../data/repo";
import { onto } from "../db/model";
import { writeIn } from "../sync/writing";

export type Loaded<T> =
  | { status: "loading" }
  | { status: "ready"; value: T }
  | { status: "error"; error: unknown };

/** Runs `load` when its deps change; drops answers that arrive after a newer one started. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]): Loaded<T> {
  const [state, setState] = useState<Loaded<T>>({ status: "loading" });
  useEffect(() => {
    let live = true;
    setState({ status: "loading" });
    load().then(
      (value) => live && setState({ status: "ready", value }),
      (error: unknown) => live && setState({ status: "error", error }),
    );
    return () => {
      live = false;
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: the caller lists what `load` depends on.
  }, deps);
  return state;
}

/**
 * What is being written in a form, on top of what is stored: a field nobody touched here follows
 * what another tab or another device stored since the form opened.
 */
export function useDraft<T extends object>(
  stored: T,
): [value: T, change: (edit: (value: T) => T) => void, isEdited: boolean] {
  const [draft, setDraft] = useState({ opened: stored, value: stored });
  const value = onto(stored, draft.opened, draft.value);
  return [
    value,
    (edit) => setDraft((d) => ({ opened: stored, value: edit(onto(stored, d.opened, d.value)) })),
    JSON.stringify(value) !== JSON.stringify(stored),
  ];
}

/** While they are being written in, a sync does not take these records away. */
export function useWriting(keys: string[]): void {
  const names = keys.join("\n");
  useEffect(() => (names ? writeIn(names.split("\n")) : undefined), [names]);
}

export function useMedicine(country: CountryId, id: string): Loaded<Medicine | undefined> {
  return useLoad(() => medicine(country, id), [country, id]);
}
