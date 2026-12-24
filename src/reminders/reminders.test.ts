import { describe, expect, test } from "bun:test";
import type { Intake, Treatment } from "../db/model";
import { treatmentsToIcs } from "./ics";
import {
  activeOn,
  adherence,
  dosesBetween,
  dosesOn,
  firstDose,
  intakeId,
  isDay,
  isLate,
  nextDose,
  startOf,
} from "./schedule";

const base: Treatment = {
  id: "t1",
  profileId: "p1",
  country: "fr",
  medId: "60234100",
  name: "DOLIPRANE 1000 mg, comprimé",
  doses: [
    { time: "20:00", amount: "1", unit: "comprimé" },
    { time: "08:00", amount: "1", unit: "comprimé" },
  ],
  days: [],
  start: "2026-10-01",
  end: "2026-10-31",
  createdAt: "2026-10-01T00:00:00Z",
};

describe("schedule", () => {
  test("within its dates, on its weekdays, unless paused", () => {
    expect(activeOn(base, "2026-09-30")).toBe(false);
    expect(activeOn(base, "2026-10-15")).toBe(true);
    expect(activeOn(base, "2026-11-01")).toBe(false);
    expect(activeOn({ ...base, days: [1] }, "2026-10-26")).toBe(true); // a Monday
    expect(activeOn({ ...base, days: [1] }, "2026-10-27")).toBe(false);
    expect(activeOn({ ...base, paused: true }, "2026-10-15")).toBe(false);
  });

  test("doses of a day by time, with what was recorded", () => {
    const taken: Intake = {
      id: intakeId("t1", "2026-10-28", "08:00"),
      treatmentId: "t1",
      profileId: "p1",
      date: "2026-10-28",
      time: "08:00",
      status: "taken",
      at: "2026-10-28T08:05:00Z",
    };
    const doses = dosesOn([base], [taken], "2026-10-28");
    expect(doses.map((d) => [d.time, d.intake?.status])).toEqual([
      ["08:00", "taken"],
      ["20:00", undefined],
    ]);
    const next = nextDose([base], [taken], new Date("2026-10-28T09:00:00"));
    expect([next?.date, next?.time]).toEqual(["2026-10-28", "20:00"]);
    expect(adherence([base], [], "2026-10-28", 2)).toEqual({ taken: 0, due: 4 });
  });
});

const intake = (date: string, time: string, status: Intake["status"] = "taken"): Intake => ({
  id: intakeId("t1", date, time),
  treatmentId: "t1",
  profileId: "p1",
  date,
  time,
  status,
  at: `${date}T${time}:00Z`,
});

describe("the doses to remind of", () => {
  const at = (s: string) => new Date(s);
  const times = (list: { treatment: Treatment; date: string; time: string }[]) =>
    list.map((d) => `${d.treatment.id} ${d.date} ${d.time}`);

  test("every treatment due at the same minute, and only what is not recorded", () => {
    const other: Treatment = { ...base, id: "t2", name: "OTHER" };
    const from = at("2026-10-15T07:59:00");
    const to = at("2026-10-15T08:00:00");
    expect(times(dosesBetween([base, other], [], from, to))).toEqual([
      "t1 2026-10-15 08:00",
      "t2 2026-10-15 08:00",
    ]);
    expect(times(dosesBetween([base, other], [intake("2026-10-15", "08:00")], from, to))).toEqual([
      "t2 2026-10-15 08:00",
    ]);
    // Not twice: the next minute starts after it.
    expect(dosesBetween([base], [], to, at("2026-10-15T08:01:00"))).toEqual([]);
  });

  test("over midnight, into the next day, and not after the last day", () => {
    const night: Treatment = {
      ...base,
      doses: [
        { time: "00:00", amount: "1", unit: "x" },
        { time: "23:59", amount: "1", unit: "x" },
      ],
    };
    const span = (day: string, next: string) =>
      times(dosesBetween([night], [], at(`${day}T23:58:30`), at(`${next}T00:00:30`)));
    expect(span("2026-10-15", "2026-10-16")).toEqual([
      "t1 2026-10-15 23:59",
      "t1 2026-10-16 00:00",
    ]);
    expect(span("2026-10-31", "2026-11-01")).toEqual(["t1 2026-10-31 23:59"]);
  });

  test("once a day through the change of hour, forwards and back", () => {
    const t: Treatment = {
      ...base,
      start: "2026-01-01",
      end: "2027-12-31",
      doses: [{ time: "02:30", amount: "1", unit: "x" }],
    };
    for (const [day, next] of [
      ["2026-10-25", "2026-10-26"],
      ["2027-03-28", "2027-03-29"],
      ["2026-11-01", "2026-11-02"],
      ["2027-03-14", "2027-03-15"],
    ] as const) {
      const end = at(`${next}T00:00:00`).getTime();
      let count = 0;
      for (let ms = at(`${day}T00:00:00`).getTime(); ms < end; ms += 60_000)
        count += dosesBetween([t], [], new Date(ms), new Date(ms + 60_000)).length;
      expect([day, count]).toEqual([day, 1]);
    }
  });
});

describe("a treatment whose hour was changed", () => {
  const moved: Treatment = { ...base, doses: [{ time: "09:00", amount: "1", unit: "comprimé" }] };

  test("the dose already taken today stays in sight", () => {
    const doses = dosesOn([moved], [intake("2026-10-15", "08:00")], "2026-10-15");
    expect(doses.map((d) => [d.time, d.intake?.status])).toEqual([
      ["08:00", "taken"],
      ["09:00", undefined],
    ]);
  });

  test("the days before keep their doses", () => {
    const past = [intake("2026-10-14", "08:00"), intake("2026-10-13", "08:00", "skipped")];
    expect(adherence([moved], past, "2026-10-15", 2)).toEqual({ taken: 1, due: 2 });
  });
});

describe("two doses at one time, from an earlier version or a backup", () => {
  const dose = (time: string, amount: string) => ({ time, amount, unit: "comprimé" });
  const twice: Treatment = {
    ...base,
    doses: [dose("08:00", "1"), dose("08:00", "2"), dose("20:00", "1")],
  };
  const taken = [intake("2026-10-15", "08:00")];

  test("are marked, as one record cannot tell them apart", () => {
    const seen = dosesOn([twice], taken, "2026-10-15");
    expect(seen.map((d) => [d.time, d.amount, d.sameTime])).toEqual([
      ["08:00", "1", { n: 1, of: 2 }],
      ["08:00", "2", { n: 2, of: 2 }],
      ["20:00", "1", undefined],
    ]);
  });

  test("one record is one dose taken, not two", () => {
    expect(adherence([twice], taken, "2026-10-16", 1)).toEqual({ taken: 1, due: 3 });
  });
});

describe("a treatment given to someone else", () => {
  const theirs: Treatment = { ...base, profileId: "p2" };
  const taken = [intake("2026-10-15", "08:00")];
  const morning = [new Date("2026-10-15T07:59:00"), new Date("2026-10-15T08:00:00")] as const;

  test("what the first person took is not taken by the second, who is still reminded", () => {
    expect(dosesOn([theirs], taken, "2026-10-15").map((d) => [d.time, d.intake])).toEqual([
      ["08:00", undefined],
      ["20:00", undefined],
    ]);
    expect(nextDose([theirs], taken, morning[0])?.time).toBe("08:00");
    expect(dosesBetween([theirs], taken, ...morning)).toHaveLength(1);
    expect(adherence([theirs], taken, "2026-10-16", 1)).toEqual({ taken: 0, due: 2 });
  });

  test("a treatment that was stopped or paused still shows what was taken that day", () => {
    for (const over of [{ end: "2026-10-14" }, { paused: true }])
      expect(
        dosesOn([{ ...base, ...over }], taken, "2026-10-15").map((d) => [d.time, d.intake?.status]),
      ).toEqual([["08:00", "taken"]]);
  });
});

describe("a treatment written down in the evening", () => {
  const evening = new Date("2026-10-15T21:00:00");
  const plan = (times: string[], over: Partial<Treatment> = {}): Treatment => {
    const { end: _, ...rest } = base;
    return {
      ...rest,
      doses: times.map((time) => ({ time, amount: "1", unit: "x" })),
      createdAt: evening.toISOString(),
      ...over,
    };
  };

  test("starts the day of its next dose", () => {
    expect(startOf(plan(["08:00"]), evening)).toBe("2026-10-16");
    expect(startOf(plan(["08:00", "20:00"]), evening)).toBe("2026-10-16");
    expect(startOf(plan(["08:00", "22:00"]), evening)).toBe("2026-10-15");
    // 15 October 2026 is a Thursday: on Mondays, and on Thursdays.
    expect(startOf(plan(["08:00"], { days: [1] }), evening)).toBe("2026-10-19");
    expect(startOf(plan(["08:00"], { days: [4] }), evening)).toBe("2026-10-22");
    // An hour not typed yet: today, as long as nothing can be said.
    expect(startOf(plan([""]), evening)).toBe("2026-10-15");
  });

  test("shows its first dose, whatever the day chosen", () => {
    const first = (t: Treatment) => {
      const d = firstDose(t, evening);
      return d && [d.date, d.time];
    };
    expect(first(plan(["08:00"], { start: "2026-10-16" }))).toEqual(["2026-10-16", "08:00"]);
    expect(first(plan(["08:00"], { start: "2026-10-15" }))).toEqual(["2026-10-16", "08:00"]);
    expect(first(plan(["00:00"], { start: "2026-12-01" }))).toEqual(["2026-12-01", "00:00"]);
    expect(first(plan(["08:00"], { start: "2026-12-01", days: [1] }))).toEqual([
      "2026-12-07",
      "08:00",
    ]);
    expect(first(plan(["08:00"], { start: "2026-10-10", end: "2026-10-12" }))).toBeNull();
    expect(first(plan(["08:00"], { start: "" }))).toBeNull();
  });

  test("a dose from before it was written down is listed, and not late", () => {
    const t = plan(["08:00", "21:30"], { start: "2026-10-15" });
    const late = (at: string, day = "2026-10-15", intakes: Intake[] = []) =>
      dosesOn([t], intakes, day).map((d) => [d.time, isLate(d, new Date(at))]);
    expect(late("2026-10-15T21:00:00")).toEqual([
      ["08:00", false],
      ["21:30", false],
    ]);
    // The minute it is due in is not over, then it is.
    expect(late("2026-10-15T21:30:59")[1]).toEqual(["21:30", false]);
    expect(late("2026-10-15T21:31:00")[1]).toEqual(["21:30", true]);
    expect(late("2026-10-16T08:01:00", "2026-10-16")[0]).toEqual(["08:00", true]);
    const taken = [intake("2026-10-16", "08:00")];
    expect(late("2026-10-16T08:01:00", "2026-10-16", taken)[0]).toEqual(["08:00", false]);
    // A date that cannot be read hides nothing.
    expect(isLate(dosesOn([{ ...t, createdAt: "" }], [], "2026-10-15")[0] as never, evening)).toBe(
      true,
    );
  });

  test("doses from before it was written down do not count as missed", () => {
    const noon = new Date("2026-10-15T12:00:00").toISOString();
    const t = plan(["08:00", "20:00"], { start: "2026-10-15", createdAt: noon });
    const evening = intake("2026-10-15", "20:00");
    expect(adherence([t], [evening], "2026-10-16")).toEqual({ taken: 1, due: 1 });
    expect(adherence([t], [], "2026-10-16")).toEqual({ taken: 0, due: 1 });
    // One recorded all the same counts, and so does every dose of the days after.
    const morning = intake("2026-10-15", "08:00");
    expect(adherence([t], [morning, evening], "2026-10-16")).toEqual({ taken: 2, due: 2 });
    expect(adherence([t], [evening], "2026-10-17")).toEqual({ taken: 1, due: 3 });
    // A plan that began before the app knew of it.
    expect(adherence([{ ...t, start: "2026-10-01" }], [evening], "2026-10-16")).toEqual({
      taken: 1,
      due: 1,
    });
  });
});

test("a day is a real one", () => {
  expect(isDay("2028-02-29")).toBe(true);
  for (const bad of ["2026-02-31", "2026-13-01", "2026-1-5", "", "2026-10-15T00:00"])
    expect(isDay(bad)).toBe(false);
});

describe("calendar file", () => {
  test("a weekly dose never rings on the start date when that is another day", () => {
    // 1 October 2026 is a Thursday; the dose is on Mondays.
    const text = { calendarName: "x", summary: () => "y" };
    const weekly = { ...base, days: [1] };
    expect(treatmentsToIcs([weekly], text)).toContain("DTSTART:20261005T080000");
    expect(treatmentsToIcs([weekly], text)).not.toContain("DTSTART:20261001");
    // Over before its first Monday: no event at all.
    expect(treatmentsToIcs([{ ...weekly, end: "2026-10-03" }], text)).not.toContain("VEVENT");
  });

  test("two doses at the same time are two events", () => {
    const d = { time: "08:00", amount: "1", unit: "x" };
    const uids = treatmentsToIcs([{ ...base, doses: [d, d] }], {
      calendarName: "x",
      summary: () => "y",
    }).match(/^UID:.*$/gm);
    expect(new Set(uids).size).toBe(2);
  });

  const ics = treatmentsToIcs(
    [
      base,
      {
        ...base,
        id: "t2",
        days: [1, 3, 5],
        end: undefined as never,
        doses: [{ time: "12:30", amount: "2", unit: "gélules" }],
      },
    ],
    { calendarName: "Médicaments", summary: (t, a, u) => `Prendre ${a} ${u} — ${t.name}` },
    new Date("2026-10-28T10:00:00Z"),
  );

  test("one event per dose time, repeating, with an alarm", () => {
    expect(ics.match(/BEGIN:VEVENT/g)?.length).toBe(3);
    expect(ics).toContain("DTSTART:20261001T080000");
    expect(ics).toContain("RRULE:FREQ=DAILY;UNTIL=20261031T235959");
    expect(ics).toContain("RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR");
    expect(ics).toContain("TRIGGER:PT0M");
  });

  test("text is escaped and long lines are folded at 75 octets", () => {
    expect(ics).toContain("SUMMARY:Prendre 1 comprimé — DOLIPRANE 1000 mg\\, comprimé");
    for (const line of ics.split("\r\n"))
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });
});

test("the night the clocks go forward, the next dose is the one that comes first", () => {
  const tz = process.env.TZ;
  process.env.TZ = "Europe/Paris";
  try {
    const night: Treatment = {
      ...base,
      start: "2026-03-01",
      doses: [
        { time: "02:45", amount: "1", unit: "x" }, // Does not exist that night: due at 03:45.
        { time: "03:15", amount: "1", unit: "x" },
      ],
    };
    const now = new Date("2026-03-29T01:58:00");
    expect(now.getTimezoneOffset()).toBe(-60);
    expect(nextDose([night], [], now)?.time).toBe("03:15");
    expect(nextDose([night], [], new Date("2026-03-29T03:20:00"))?.time).toBe("02:45");
    expect(nextDose([night], [], new Date("2026-03-28T01:58:00"))?.time).toBe("02:45");
  } finally {
    // Assigning undefined would write the word: the timezone of the other tests is set back.
    process.env.TZ = tz ?? "UTC";
  }
});
