import { useEffect, useRef, useState } from "react";
import type { CountryId, Medicine } from "../../shared/schema";
import { medicine } from "../data/repo";
import { onto } from "../db/model";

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
 * The row with this id. Deleted, in another tab or on another device, it is what it last was:
 * what is being written in its form stays on screen, and saving puts it back.
 */
export function useRow<T extends { id: string }>(
  rows: T[],
  id: string | undefined,
): { row: T | undefined; isGone: boolean } {
  const now = rows.find((r) => r.id === id);
  const last = useRef(now);
  useEffect(() => {
    if (now) last.current = now;
  }, [now]);
  const row = now ?? (last.current?.id === id ? last.current : undefined);
  return { row, isGone: !now && row !== undefined };
}

/**
 * What is being written in a form, on top of what is stored: a field nobody touched here follows
 * what another tab or another device stored since the form opened. `opened` is what each field
 * showed when it was first written in.
 */
export function useDraft<T extends object>(
  stored: T,
): { value: T; opened: T; change: (edit: (value: T) => T) => void; isEdited: boolean } {
  const [draft, setDraft] = useState({ opened: stored, value: stored });
  const onStored = (d: typeof draft) => ({
    opened: onto(stored, d.value, d.opened),
    value: onto(stored, d.opened, d.value),
  });
  const { opened, value } = onStored(draft);
  return {
    value,
    opened,
    change: (edit) =>
      setDraft((d) => {
        const now = onStored(d);
        return { opened: now.opened, value: edit(now.value) };
      }),
    isEdited: JSON.stringify(value) !== JSON.stringify(stored),
  };
}

export function useMedicine(country: CountryId, id: string): Loaded<Medicine | undefined> {
  return useLoad(() => medicine(country, id), [country, id]);
}
