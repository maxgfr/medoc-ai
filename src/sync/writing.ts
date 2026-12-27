/**
 * What is being written in a form, in any tab: a sync does not take it away. Said with locks, which
 * every tab can see and which the browser releases when a tab closes.
 */
const PREFIX = "medoc-ai:writing:";

/** Says that these records (`items/<id>`) are being written in, until the function returned is called. */
export function writeIn(keys: string[]): () => void {
  let stop = () => {};
  const stopped = new Promise<void>((resolve) => {
    stop = resolve;
  });
  // Several tabs may write in the same one.
  for (const key of keys)
    void navigator.locks
      ?.request(`${PREFIX}${key}`, { mode: "shared" }, () => stopped)
      .catch(() => {});
  return stop;
}

export async function beingWritten(): Promise<Set<string>> {
  const { held = [] } = (await navigator.locks?.query()) ?? {};
  return new Set(
    held.flatMap(({ name }) => (name?.startsWith(PREFIX) ? name.slice(PREFIX.length) : [])),
  );
}
