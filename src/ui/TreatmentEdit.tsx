import { type FormEvent, useState } from "react";
import type { CountryId } from "../../shared/schema";
import { useNow } from "../app/clock";
import { deleteTreatment, kept, saveTreatment } from "../db/db";
import { type Dose, type Treatment, uid } from "../db/model";
import { formatDate } from "../i18n";
import { useLocale, useT } from "../i18n/react";
import { firstDose, hasSameTime, localDay, startOf } from "../reminders/schedule";
import { useDraft, useMedicine, useWriting } from "./hooks";
import { Button, Empty, Field, Icon, LinkButton, Notice, PageTitle, Spinner } from "./kit";
import { go, href } from "./router";
import { useApp } from "./state";

export function TreatmentEdit(
  props: { id: string } | { country: CountryId; med: string; item?: string },
) {
  const t = useT();
  const { treatments } = useApp();
  const [shown] = useState(() => "id" in props && treatments.some((x) => x.id === props.id));
  if ("id" in props) {
    const tr = treatments.find((x) => x.id === props.id);
    return tr ? (
      <TreatmentForm key={tr.id} initial={tr} />
    ) : (
      <Empty icon="pill" title={t(shown ? "common.deletedElsewhere" : "common.notFound")} />
    );
  }
  return (
    <NewTreatment
      country={props.country}
      med={props.med}
      {...(props.item ? { item: props.item } : {})}
    />
  );
}

/** A tablet-like default unit from the form ("comprimé pelliculé" → "comprimé"). */
function unitFor(form: string | undefined, fallback: string): string {
  if (!form) return fallback;
  const first = form.split(/[\s,]/)[0]?.toLowerCase();
  return first && first.length < 16 ? first : fallback;
}

function NewTreatment({ country, med, item }: { country: CountryId; med: string; item?: string }) {
  const t = useT();
  const { active } = useApp();
  const m = useMedicine(country, med);
  if (m.status === "loading") return <Spinner />;
  if (m.status === "error" || !m.value) return <Empty icon="pill" title={t("common.unknownMed")} />;
  const tr: Treatment = {
    id: uid(),
    profileId: active.id,
    country,
    medId: med,
    name: m.value.name,
    ...(item ? { itemId: item } : {}),
    doses: [{ time: "08:00", amount: "1", unit: unitFor(m.value.form, t("treat.unitDefault")) }],
    days: [],
    start: localDay(new Date()),
    createdAt: new Date().toISOString(),
  };
  return <TreatmentForm initial={tr} isNew />;
}

function TreatmentForm({ initial, isNew = false }: { initial: Treatment; isNew?: boolean }) {
  const t = useT();
  const locale = useLocale();
  const { reload, items, profiles } = useApp();
  const now = useNow();
  // A new plan is made again each time the page is drawn: the first one is being filled in.
  const [opened] = useState(initial);
  const stored = isNew ? opened : initial;
  const [written, setTr, isEdited] = useDraft(stored);
  useWriting(
    isNew || isEdited
      ? [`profiles/${written.profileId}`, ...(isNew ? [] : [`treatments/${written.id}`])]
      : [],
  );
  // A new plan starts the day of its next dose, until someone chooses the day.
  const [startChosen, setStartChosen] = useState(!isNew);
  const tr = startChosen ? written : { ...written, start: startOf(written, now) };
  const first = isNew ? firstDose(tr, now) : null;
  const [confirm, setConfirm] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const boxes = items.filter(
    (i) => i.profileId === tr.profileId && i.medId === tr.medId && i.country === tr.country,
  );
  const nameOf = (id: string) => profiles.find((p) => p.id === id)?.name ?? "";
  const weekdays = t("treat.weekdays").split(",");
  // Monday first in the picker.
  const order = [1, 2, 3, 4, 5, 6, 0];

  const setDose = (i: number, patch: Partial<Dose>) =>
    setTr((p) => ({ ...p, doses: p.doses.map((d, n) => (n === i ? { ...d, ...patch } : d)) }));
  const setOpt = (k: "end" | "notes" | "itemId", v: string) =>
    setTr((p) => {
      const next = { ...p };
      if (v) next[k] = v;
      else delete next[k];
      return next;
    });

  // A dose is recorded by its time: with twice the same one, taking one would tick both.
  const sameTime = hasSameTime(tr.doses);

  async function store(next: Treatment) {
    if (sameTime) return;
    const doses = [...next.doses].sort((a, b) => a.time.localeCompare(b.time));
    if (!(await kept(saveTreatment({ ...next, doses }, undefined, stored))))
      return setUnsaved(true);
    await reload();
    go({ name: "treatments" }, { replace: true });
  }

  function save(e: FormEvent) {
    e.preventDefault();
    void store(tr);
  }

  async function remove() {
    if (!(await kept(deleteTreatment(tr.id)))) return setUnsaved(true);
    await reload();
    go({ name: "treatments" }, { replace: true });
  }

  return (
    <form onSubmit={save} className="grid gap-4">
      <PageTitle title={tr.name} subtitle={isNew ? t("treat.new") : t("treat.edit")} />
      {unsaved ? <Notice tone="error">{t("common.notStored")}</Notice> : null}
      <section className="card grid gap-3">
        <h2 className="font-semibold">{t("treat.doses")}</h2>
        {tr.doses.map((d, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: rows are positions in a controlled list; a key on the time would remount the row while it is typed in.
            key={i}
            className="grid grid-cols-[auto_1fr_auto] items-end gap-2 sm:grid-cols-[auto_5rem_1fr_auto]"
          >
            <Field label={t("treat.time")}>
              <input
                className="input"
                type="time"
                required
                value={d.time}
                onChange={(e) => setDose(i, { time: e.target.value })}
              />
            </Field>
            <Field label={t("treat.amount")}>
              <input
                className="input"
                inputMode="decimal"
                required
                value={d.amount}
                onChange={(e) => setDose(i, { amount: e.target.value })}
              />
            </Field>
            {/* On a phone the unit has a line of its own: cut to "com", it says nothing. */}
            <div className="order-last col-span-3 sm:order-none sm:col-span-1">
              <Field label={t("treat.unit")}>
                <input
                  className="input"
                  required
                  value={d.unit}
                  onChange={(e) => setDose(i, { unit: e.target.value })}
                />
              </Field>
            </div>
            <button
              type="button"
              className="mb-1 rounded-lg p-2 text-stone-500 hover:bg-stone-100 disabled:opacity-30 dark:hover:bg-stone-800"
              aria-label={t("common.delete")}
              disabled={tr.doses.length === 1}
              onClick={() => setTr((p) => ({ ...p, doses: p.doses.filter((_, n) => n !== i) }))}
            >
              <Icon name="trash" className="size-4" />
            </button>
          </div>
        ))}
        {sameTime ? <Notice tone="error">{t("treat.sameTime")}</Notice> : null}
        <Button
          variant="ghost"
          icon="plus"
          className="w-fit"
          onClick={() =>
            setTr((p) => ({
              ...p,
              doses: [
                ...p.doses,
                {
                  ...(p.doses.at(-1) ?? { amount: "1", unit: t("treat.unitDefault") }),
                  time:
                    ["20:00", "12:00", "16:00", "22:00", "08:00"].find(
                      (time) => !p.doses.some((d) => d.time === time),
                    ) ?? "",
                },
              ],
            }))
          }
        >
          {t("treat.addDose")}
        </Button>
      </section>

      <section className="card grid gap-3">
        <h2 className="font-semibold">{t("treat.days")}</h2>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className="chip"
            aria-pressed={!tr.days.length}
            onClick={() => setTr((p) => ({ ...p, days: [] }))}
          >
            {t("treat.everyDay")}
          </button>
          {order.map((d) => (
            <button
              key={d}
              type="button"
              className="chip"
              aria-pressed={tr.days.includes(d)}
              onClick={() =>
                setTr((p) => {
                  const days = p.days.includes(d) ? p.days.filter((x) => x !== d) : [...p.days, d];
                  return { ...p, days: days.length === 7 ? [] : days.sort() };
                })
              }
            >
              {weekdays[d]}
            </button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("treat.start")}>
            <input
              className="input"
              type="date"
              required
              value={tr.start}
              onChange={(e) => {
                setStartChosen(true);
                setTr((p) => ({ ...p, start: e.target.value }));
              }}
            />
          </Field>
          <Field label={t("treat.end")} hint={t("treat.endHint")}>
            <input
              className="input"
              type="date"
              min={tr.start}
              value={tr.end ?? ""}
              onChange={(e) => setOpt("end", e.target.value)}
            />
          </Field>
        </div>
        {first ? (
          <p className="text-sm text-stone-600 dark:text-stone-300" role="status">
            {t("treat.firstDose", {
              date: formatDate(locale, first.date, "long"),
              time: first.time,
            })}
          </p>
        ) : null}
        {boxes.length ? (
          <Field label={t("treat.box")}>
            <select
              className="input"
              value={tr.itemId ?? ""}
              onChange={(e) => setOpt("itemId", e.target.value)}
            >
              <option value="">{t("treat.noBox")}</option>
              {boxes.map((b) => (
                <option key={b.id} value={b.id}>
                  {[b.lot, b.expiry, b.quantity].filter(Boolean).join(" · ") || b.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <Field label={t("treat.notes")}>
          <input
            className="input"
            placeholder={t("treat.notesHint")}
            value={tr.notes ?? ""}
            onChange={(e) => setOpt("notes", e.target.value)}
          />
        </Field>
        {profiles.length > 1 ? (
          <Field label={t("cabinet.profile")}>
            <select
              className="input"
              value={tr.profileId}
              onChange={(e) => setTr((p) => ({ ...p, profileId: e.target.value }))}
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {!isNew && tr.profileId !== initial.profileId ? (
          <Notice>
            {t("treat.givenTo", { from: nameOf(initial.profileId), to: nameOf(tr.profileId) })}
          </Notice>
        ) : null}
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" icon="check">
          {t("common.save")}
        </Button>
        <LinkButton
          variant="secondary"
          href={href({ name: "med", country: tr.country, id: tr.medId })}
          icon="doc"
        >
          {t("med.tabLeaflet")}
        </LinkButton>
        {!isNew ? (
          <>
            <Button
              variant="ghost"
              // Not a submit button, so the form has to be asked: a plan without a date or an hour
              // reminds of nothing, and no backup holding it can be restored.
              onClick={(e) => {
                if (e.currentTarget.form?.reportValidity())
                  void store({ ...tr, paused: !tr.paused });
              }}
            >
              {tr.paused ? t("treat.resume") : t("treat.pause")}
            </Button>
            {confirm ? (
              <span className="flex items-center gap-2 text-sm">
                {t("common.confirmDelete")}
                <Button variant="danger" onClick={() => void remove()}>
                  {t("common.yes")}
                </Button>
                <Button variant="ghost" onClick={() => setConfirm(false)}>
                  {t("common.no")}
                </Button>
              </span>
            ) : (
              <Button variant="danger" icon="trash" onClick={() => setConfirm(true)}>
                {t("common.delete")}
              </Button>
            )}
          </>
        ) : null}
      </div>
    </form>
  );
}
