/**
 * What every screen reads: the profiles and the active one, every box and
 * treatment on the device, the countries with an index and their alerts.
 * Small enough to load whole; screens call `reload` after a write.
 */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import type { Alert, CountryId, Manifest } from "../../shared/schema";
import { type Concern, concerns, unchecked } from "../alerts/match";
import { useToday } from "../app/clock";
import type { Scope } from "../countries/registry";
import { forget, alerts as loadAlerts, manifest, publishedCountries } from "../data/repo";
import {
  allItems,
  allLocalDatasets,
  allProfiles,
  allTreatments,
  getKv,
  makeProfile,
  setKv,
} from "../db/db";
import { type Item, PROFILE_COLORS, type Profile, type Treatment, uid } from "../db/model";
import { useT } from "../i18n/react";
import { APPLIED_EVENT } from "../sync/switch";

interface AppState {
  ready: boolean;
  profiles: Profile[];
  active: Profile;
  setActive: (id: string) => Promise<void>;
  /** Where searches look: every country (the default) or one. */
  scope: Scope;
  setScope: (s: Scope) => Promise<void>;
  /** Countries with an index, published or imported on this device. */
  available: CountryId[];
  /** Each country's index manifest: its version and date. */
  manifests: Partial<Record<CountryId, Manifest>>;
  items: Item[];
  treatments: Treatment[];
  alertsBy: Partial<Record<CountryId, Alert[]>>;
  /** Countries whose alerts could not be read the last time; `alertsBy` keeps the previous ones, if any. */
  alertsUnread: CountryId[];
  /**
   * Asks the server for the latest index of every country (also done on its own).
   * Resolves to the countries that could not be checked.
   */
  refreshData: () => Promise<CountryId[]>;
  /** Everything that needs attention, all profiles. */
  concerns: Concern[];
  /** Countries of someone's boxes or treatments whose alerts could not be checked. */
  unchecked: CountryId[];
  online: boolean;
  /** The browser gives this site no storage at all: nothing can be kept. */
  noStorage: boolean;
  reload: () => Promise<void>;
}

const Ctx = createContext<AppState | null>(null);

const PLACEHOLDER: Profile = {
  id: "",
  name: "",
  color: PROFILE_COLORS[0] ?? "#047857",
  createdAt: "",
};

export function AppProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const [ready, setReady] = useState(false);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [activeId, setActiveId] = useState("");
  const [scope, setScopeState] = useState<Scope>("all");
  const [available, setAvailable] = useState<CountryId[]>([]);
  const [manifests, setManifests] = useState<Partial<Record<CountryId, Manifest>>>({});
  const [items, setItems] = useState<Item[]>([]);
  const [treatments, setTreatments] = useState<Treatment[]>([]);
  const [alertsBy, setAlertsBy] = useState<Partial<Record<CountryId, Alert[]>>>({});
  const [alertsUnread, setAlertsUnread] = useState<CountryId[]>([]);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [noStorage, setNoStorage] = useState(false);
  // An app left open all night must not show yesterday's doses as today's.
  const today = useToday();

  const reload = useCallback(async () => {
    let ps = await allProfiles();
    if (!ps.length) {
      const me: Profile = {
        id: uid(),
        name: t("profile.me"),
        color: PROFILE_COLORS[0] ?? "#047857",
        createdAt: new Date().toISOString(),
      };
      // A full storage must not keep the app from starting: the profile lives in memory then.
      await makeProfile(me).catch(() => {});
      ps = [me];
    }
    const stored = await getKv<string>("activeProfile");
    setProfiles(ps);
    setActiveId(ps.some((p) => p.id === stored) ? (stored as string) : (ps[0]?.id ?? ""));
    setItems(await allItems());
    setTreatments(await allTreatments());
  }, [t]);

  /**
   * The countries, their manifests and alerts. `fresh` forgets everything read
   * so far, so the next medicine opened comes from the latest index.
   */
  const loadIndexes = useCallback(async (fresh: boolean) => {
    if (fresh) forget();
    const published = await publishedCountries();
    const local = (await allLocalDatasets().catch(() => [])).map((d) => d.country);
    const avail = [...new Set([...published, ...local])];
    const ms = await Promise.all(
      avail.map(async (c) => [c, await manifest(c).catch(() => null)] as const),
    );
    setAvailable(avail);
    setManifests(
      Object.fromEntries(ms.filter(([, m]) => m)) as Partial<Record<CountryId, Manifest>>,
    );
    const read = await Promise.all(
      avail.map(async (c) => [c, await loadAlerts(c).catch(() => null)] as const),
    );
    // An alert already on screen does not go because the next check failed.
    setAlertsBy((before) =>
      Object.fromEntries(
        read.flatMap(([c, list]) => {
          const known = list ?? before[c];
          return known ? [[c, known]] : [];
        }),
      ),
    );
    const unread = read.flatMap(([c, list]) => (list ? [] : [c]));
    setAlertsUnread(unread);
    const failed = avail.filter((c) => unread.includes(c) || !ms.some(([x, m]) => x === c && m));
    return { avail, failed };
  }, []);

  useEffect(() => {
    void (async () => {
      await reload().catch(() => {
        // No database (blocked site data, a private window): leaflets can still be read.
        setProfiles([{ ...PLACEHOLDER, id: "memory", name: t("profile.me") }]);
        setNoStorage(true);
      });
      const { avail } = await loadIndexes(false);
      const stored = await getKv<Scope>("scope").catch(() => undefined);
      setScopeState(stored && (stored === "all" || avail.includes(stored)) ? stored : "all");
      setReady(true);
    })();
  }, [reload, loadIndexes, t]);

  // What another tab recorded meanwhile is read again when this one is shown: a dose taken there
  // must not look due here. So is what a sync brought, at once.
  useEffect(() => {
    const applied = () => void reload().catch(() => {});
    const shown = () => {
      if (document.visibilityState === "visible") applied();
    };
    document.addEventListener("visibilitychange", shown);
    window.addEventListener(APPLIED_EVENT, applied);
    return () => {
      document.removeEventListener("visibilitychange", shown);
      window.removeEventListener(APPLIED_EVENT, applied);
    };
  }, [reload]);

  // An installed app can stay open for days: check for a newer index when it comes back to the front,
  // at most every 30 minutes, and every 6 hours while it stays open.
  useEffect(() => {
    let last = Date.now();
    const check = () => {
      if (
        document.visibilityState !== "visible" ||
        !navigator.onLine ||
        Date.now() - last < 30 * 60_000
      )
        return;
      last = Date.now();
      void loadIndexes(true);
    };
    const now = () => {
      last = 0;
      check();
    };
    const timer = setInterval(now, 6 * 3600_000);
    document.addEventListener("visibilitychange", check);
    // Opened offline, the app may have no index at all: ask as soon as there is a network.
    window.addEventListener("online", now);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", now);
    };
  }, [loadIndexes]);

  useEffect(() => {
    const on = () => setOnline(navigator.onLine);
    window.addEventListener("online", on);
    window.addEventListener("offline", on);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", on);
    };
  }, []);

  const value = useMemo<AppState>(() => {
    const active = profiles.find((p) => p.id === activeId) ?? profiles[0] ?? PLACEHOLDER;
    return {
      ready,
      profiles,
      active,
      setActive: async (id) => {
        await setKv("activeProfile", id).catch(() => {});
        setActiveId(id);
      },
      scope,
      setScope: async (s) => {
        await setKv("scope", s).catch(() => {});
        setScopeState(s);
      },
      available,
      manifests,
      items,
      treatments,
      alertsBy,
      alertsUnread,
      refreshData: async () => (await loadIndexes(true)).failed,
      concerns: concerns(items, treatments, alertsBy, today),
      unchecked: unchecked(items, treatments, alertsBy, alertsUnread, today),
      online,
      noStorage,
      reload,
    };
  }, [
    ready,
    profiles,
    activeId,
    scope,
    available,
    manifests,
    items,
    treatments,
    alertsBy,
    alertsUnread,
    today,
    online,
    noStorage,
    reload,
    loadIndexes,
  ]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp must be used inside <AppProvider>");
  return v;
}

/** The active profile's boxes and treatments. */
export function useMine() {
  const { items, treatments, active, concerns: all, alertsBy, alertsUnread } = useApp();
  const today = useToday();
  return useMemo(() => {
    const mine = {
      items: items.filter((i) => i.profileId === active.id),
      treatments: treatments.filter((t) => t.profileId === active.id),
    };
    return {
      ...mine,
      concerns: all.filter((c) => c.profileId === active.id),
      unchecked: unchecked(mine.items, mine.treatments, alertsBy, alertsUnread, today),
    };
  }, [items, treatments, active.id, all, alertsBy, alertsUnread, today]);
}
