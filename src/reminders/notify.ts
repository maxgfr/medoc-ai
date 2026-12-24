/**
 * Notifications from the page itself: at each dose time while the app is open
 * (or recently in the background), and once for new alerts. Without a push
 * server nothing can ring while the app is closed; the calendar export does.
 */
import { useEffect, useRef } from "react";
import { everyMinute } from "../app/clock";
import { getKv, intakesOn, setKv } from "../db/db";
import type { Intake, Profile } from "../db/model";
import type { Translate } from "../i18n";
import { useT } from "../i18n/react";
import { useApp } from "../ui/state";
import { type DueDose, dosesBetween, localDay } from "./schedule";

export const REMINDERS_KEY = "reminders";

/**
 * Reminders were asked for here, and the browser still allows them: the permission can be taken
 * back in its settings, or by the browser itself for a site not opened lately.
 */
export async function remindersActive(): Promise<boolean> {
  return (
    typeof Notification !== "undefined" &&
    Notification.permission === "granted" &&
    Boolean(await getKv<boolean>(REMINDERS_KEY))
  );
}

/** Throws when it cannot be shown: what it told of is then not known to the person. */
export async function notify(title: string, body: string, tag: string): Promise<void> {
  if (typeof Notification === "undefined" || Notification.permission !== "granted")
    throw new Error("Notifications are not allowed");
  const reg = await navigator.serviceWorker?.getRegistration();
  const options = { body, tag, icon: "./icon.svg", badge: "./icon.svg" };
  if (reg) await reg.showNotification(title, options);
  else new Notification(title, options);
}

export async function askPermission(): Promise<NotificationPermission> {
  if (typeof Notification === "undefined") return "denied";
  return Notification.permission === "default"
    ? Notification.requestPermission()
    : Notification.permission;
}

/** A dose whose time passed while the computer slept is still worth a reminder for this long. */
const LATE_MS = 60 * 60_000;

/**
 * Reminds of these doses. One reminder the browser does not show (its worker is not ready yet)
 * does not cost the others theirs. Resolves to whether all were shown; `told` keeps the ones
 * that were, so that trying again does not remind of them twice.
 */
export async function remindOf(
  doses: DueDose[],
  profiles: Profile[],
  t: Translate,
  told: Set<string>,
): Promise<boolean> {
  let all = true;
  for (const dose of doses) {
    // Two doses at one time are two notifications: with one tag, the second hides the first.
    const tag = `dose-${dose.treatment.id}-${dose.date}-${dose.time}${dose.sameTime ? `-${dose.sameTime.n}` : ""}`;
    if (told.has(tag)) continue;
    const who = profiles.find((p) => p.id === dose.treatment.profileId)?.name;
    try {
      await notify(
        t("treat.reminderTitle", { name: dose.treatment.name }),
        `${t("treat.reminderBody", { amount: dose.amount, unit: dose.unit, time: dose.time })}${who && profiles.length > 1 ? ` · ${who}` : ""}`,
        tag,
      );
      told.add(tag);
    } catch {
      all = false;
    }
  }
  return all;
}

/** Reminds of each dose at its time while the page lives; also tells about new alerts once. */
export function useInAppReminders(): void {
  const t = useT();
  const { treatments, profiles, concerns, ready } = useApp();
  /** Doses up to this time were dealt with. */
  const done = useRef(Date.now());
  /** Doses reminded of while another one of the same time still has to be. */
  const told = useRef(new Set<string>());

  useEffect(() => {
    if (!ready) return;
    const remind = async () => {
      const now = new Date();
      const from = new Date(Math.max(done.current, now.getTime() - LATE_MS));
      done.current = now.getTime();
      if (!dosesBetween(treatments, [], from, now).length) return;
      let intakes: Intake[];
      try {
        if (!(await getKv<boolean>(REMINDERS_KEY))) return;
        const days = [...new Set([localDay(from), localDay(now)])];
        intakes = (await Promise.all(days.map(intakesOn))).flat();
      } catch (err) {
        // The storage did not answer: these doses are looked at again in a minute, not forgotten.
        done.current = Math.min(done.current, from.getTime());
        throw err;
      }
      const doses = dosesBetween(treatments, intakes, from, now);
      if (await remindOf(doses, profiles, t, told.current)) told.current.clear();
      // The ones that were not shown are tried again in a minute, too.
      else done.current = Math.min(done.current, from.getTime());
    };
    return everyMinute(() => void remind().catch(() => {}));
  }, [ready, treatments, profiles, t]);

  useEffect(() => {
    if (!ready || !concerns.length) return;
    void (async () => {
      const seen = new Set((await getKv<string[]>("seenAlerts")) ?? []);
      const keys = concerns.map((c) => `${c.kind}:${c.alert?.id ?? c.itemId ?? c.medId}`);
      const fresh = keys.filter((k) => !seen.has(k));
      if (!fresh.length) return;
      if (await getKv<boolean>(REMINDERS_KEY))
        await notify(t("alert.title"), t("alert.notifyText", { count: fresh.length }), "alerts");
      // Only then: alerts whose notification was refused are told about at the next opening.
      await setKv("seenAlerts", keys);
    })().catch(() => {});
  }, [ready, concerns, t]);
}
