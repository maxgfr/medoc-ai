/**
 * Whether what a person enters is also kept on a storage of their own (`sync.ts`, localkeep).
 * Nothing else of it is loaded until that is set up, or its panel is opened: without it, Medoc
 * starts and works as if it did not exist.
 */
import { syncSwitch } from "localkeep/switch";

/** Sent to the window when a sync, in any tab, changed what is stored. */
export const APPLIED_EVENT = "medoc-ai:applied";

export const sync = syncSwitch("medoc-ai", () => import("./sync"));
