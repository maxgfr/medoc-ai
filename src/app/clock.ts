/**
 * The time of day, for a page that stays open: what is due, late or expired
 * changes with the minute and, at midnight, with the day.
 */
import { useEffect, useState } from "react";
import { localDay } from "../reminders/schedule";

/**
 * Calls `tick` at the start of every minute, and as soon as the page is shown
 * again (a phone stops the timers of a page in the background).
 */
export function everyMinute(tick: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const next = () => {
    timer = setTimeout(
      () => {
        next();
        tick();
      },
      60_000 - (Date.now() % 60_000) + 50,
    );
  };
  const shown = () => {
    if (document.visibilityState === "visible") tick();
  };
  next();
  document.addEventListener("visibilitychange", shown);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", shown);
  };
}

/** The current time, refreshed every minute. */
export function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => everyMinute(() => setNow(new Date())), []);
  return now;
}

/** Today, as YYYY-MM-DD; changes at midnight. */
export function useToday(): string {
  const [today, setToday] = useState(() => localDay(new Date()));
  useEffect(() => everyMinute(() => setToday(localDay(new Date()))), []);
  return today;
}
