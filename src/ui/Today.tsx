import { useEffect, useState } from "react";
import { useNow } from "../app/clock";
import { deleteIntake, intakesOn, kept, putIntake } from "../db/db";
import type { Intake } from "../db/model";
import { formatDate } from "../i18n";
import { useLocale, useT } from "../i18n/react";
import {
  addDays,
  type DueDose,
  dosesOn,
  isLate,
  localDay,
  nextDose,
  recordId,
} from "../reminders/schedule";
import { Badge, Button, Empty, Icon, LinkButton, Notice, PageTitle, Spinner } from "./kit";
import { go, href } from "./router";
import { useApp, useMine } from "./state";

export function Today({ date }: { date?: string }) {
  const t = useT();
  const locale = useLocale();
  const { active } = useApp();
  const { treatments } = useMine();
  // Every minute: a dose becomes late, and at midnight the page is the next day's.
  const now = useNow();
  const today = localDay(now);
  const day = date ?? today;
  const [unsaved, setUnsaved] = useState(false);
  /** `intakes` is null when they could not be read: nothing can be said of a dose then. */
  const [loaded, setLoaded] = useState<{ day: string; intakes: Intake[] | null } | null>(null);

  const read = (d: string) => intakesOn(d).catch(() => null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again each minute, on return to the page and with the treatments, as another tab or another device may have recorded a dose.
  useEffect(() => {
    let live = true;
    void read(day).then((intakes) => live && setLoaded({ day, intakes }));
    return () => {
      live = false;
    };
  }, [day, now, treatments]);

  async function record(d: DueDose, status: "taken" | "skipped" | null) {
    const id = d.intake?.id ?? recordId(d.treatment, d.date, d.time, loaded?.intakes ?? []);
    const ok = await kept(
      status === null
        ? deleteIntake(id, d.intake)
        : putIntake(
            {
              id,
              treatmentId: d.treatment.id,
              profileId: d.treatment.profileId,
              date: d.date,
              time: d.time,
              status,
              at: new Date().toISOString(),
              amount: d.amount,
              unit: d.unit,
            },
            d.intake ?? null,
          ),
    );
    setUnsaved(!ok);
    // The list stays in place while it is read again: no spinner under the finger.
    const intakes = await read(d.date);
    // Another day may have been opened meanwhile: it stays.
    setLoaded((shown) => (shown?.day === d.date ? { day: d.date, intakes } : shown));
  }

  const ready = loaded?.day === day;
  const intakes = ready ? loaded.intakes : null;
  const doses = intakes ? dosesOn(treatments, intakes, day) : [];
  const upcoming = intakes && day === today ? nextDose(treatments, intakes, now) : null;

  return (
    <div className="grid gap-4">
      <PageTitle
        title={day === today ? t("today.title") : formatDate(locale, day, "long")}
        subtitle={active.name}
      >
        <LinkButton href={href({ name: "treatments" })} variant="secondary" icon="pill">
          {t("treat.title")}
        </LinkButton>
      </PageTitle>
      {unsaved ? <Notice tone="error">{t("common.notStored")}</Notice> : null}
      <div className="flex items-center justify-between">
        <button
          type="button"
          className="rounded-lg p-2 hover:bg-stone-200 dark:hover:bg-stone-800"
          aria-label={t("today.prevDay")}
          onClick={() => go({ name: "today", date: addDays(day, -1) }, { replace: true })}
        >
          <Icon name="left" />
        </button>
        <span className="text-sm font-medium">{formatDate(locale, day, "long")}</span>
        <button
          type="button"
          className="rounded-lg p-2 hover:bg-stone-200 dark:hover:bg-stone-800"
          aria-label={t("today.nextDay")}
          onClick={() => go({ name: "today", date: addDays(day, 1) }, { replace: true })}
        >
          <Icon name="right" />
        </button>
      </div>
      {upcoming?.date === today ? (
        <p className="text-sm text-stone-600 dark:text-stone-300">
          {t("today.next", { name: upcoming.treatment.name, time: upcoming.time })}
        </p>
      ) : null}
      {!ready ? (
        <Spinner />
      ) : !intakes ? (
        <Notice tone="error">
          {t("today.unread")}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => void read(day).then((again) => setLoaded({ day, intakes: again }))}
          >
            {t("common.retry")}
          </button>
        </Notice>
      ) : doses.length ? (
        <ul className="grid gap-2">
          {doses.map((d) => {
            const late = isLate(d, now);
            return (
              <li
                key={`${d.treatment.id}-${d.time}-${d.sameTime?.n ?? 1}`}
                className={`card flex flex-wrap items-center gap-3 py-3 ${d.intake?.status === "taken" && !d.sameTime ? "opacity-70" : ""}`}
              >
                <span className="num w-14 text-lg font-bold">{d.time}</span>
                <span className="min-w-0 grow basis-40">
                  <a
                    href={href({ name: "treatment", id: d.treatment.id })}
                    className="block font-medium break-words hover:underline"
                  >
                    {d.treatment.name}
                  </a>
                  <span className="text-xs text-stone-500">
                    {d.amount} {d.unit}
                    {d.treatment.notes ? ` · ${d.treatment.notes}` : ""}
                  </span>
                </span>
                {d.sameTime ? (
                  <span className="basis-full text-sm text-amber-800 dark:text-amber-300">
                    {t(d.intake ? "today.sameTimeRecorded" : "today.sameTime", {
                      count: d.sameTime.of,
                      time: d.time,
                    })}{" "}
                    <a href={href({ name: "treatment", id: d.treatment.id })} className="underline">
                      {t("today.sameTimeFix")}
                    </a>
                  </span>
                ) : d.intake ? (
                  <span className="ml-auto flex items-center gap-2">
                    <Badge tone={d.intake.status === "taken" ? "ok" : "neutral"}>
                      {d.intake.status === "taken" ? t("today.taken") : t("today.skipped")}
                    </Badge>
                    <Button variant="ghost" onClick={() => void record(d, null)}>
                      {t("today.undo")}
                    </Button>
                  </span>
                ) : (
                  <span className="ml-auto flex items-center gap-2">
                    {late ? <Badge tone="warn">{t("today.late")}</Badge> : null}
                    <Button variant="ghost" onClick={() => void record(d, "skipped")}>
                      {t("today.skip")}
                    </Button>
                    <Button icon="check" onClick={() => void record(d, "taken")}>
                      {t("today.taken")}
                    </Button>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <Empty icon="today" title={treatments.length ? t("today.nothing") : t("treat.empty")} />
      )}
    </div>
  );
}
