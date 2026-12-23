/**
 * From a scanned code to a medicine. A box is looked up in every country with
 * an index, whatever the search scope: the countries that own the code first
 * (a CIP13 is French, a PZN German), then the one picked for searches, then
 * the others; within each, every key the code may be. Digits that say no country
 * can be several medicines: all of them are returned, and the person picks.
 */
import type { ParsedCode } from "../../shared/codes/gs1";
import type { CountryId, Medicine } from "../../shared/schema";
import { REGISTRY, type Scope } from "../countries/registry";
import { codeToId, medicine } from "../data/repo";
import { isDay } from "../reminders/schedule";

export interface Resolved {
  country: CountryId;
  med: Medicine;
  /** The pack key the code matched. */
  key: string;
  /** The code it was found by, with the lot and expiry it carries. */
  code: ParsedCode;
}

/** An index could not be read, so "no medicine has this code" cannot be said. */
export class Unreachable extends Error {
  constructor(readonly countries: CountryId[]) {
    super(`Index not reachable: ${countries.join(", ")}`);
  }
}

export function countryOrder(code: ParsedCode, scope: Scope, available: CountryId[]): CountryId[] {
  const owners = available.filter((c) => REGISTRY[c].owns(code));
  const preferred = scope === "all" ? [] : [scope];
  const rest = [...preferred, ...available].filter(
    (c) => available.includes(c) && !owners.includes(c),
  );
  return [...new Set([...owners, ...rest])];
}

/** The countries that certainly issued this code, whether or not they have an index. */
export function owners(code: ParsedCode): CountryId[] {
  return (Object.keys(REGISTRY) as CountryId[]).filter((c) => REGISTRY[c].owns(code));
}

/** Told of the countries whose index could not be read when something was found without them. */
export type OnUnread = (countries: CountryId[]) => void;

/**
 * Every medicine the code may be; one, for a code that names its country. When an index
 * that could hold another one was not read, `onUnread` says which.
 */
export async function resolveCode(
  code: ParsedCode,
  scope: Scope,
  available: CountryId[],
  onUnread: OnUnread = () => {},
): Promise<Resolved[]> {
  const order = countryOrder(code, scope, available);
  const found: Resolved[] = [];
  const failed: CountryId[] = [];
  for (const country of order) {
    const m = REGISTRY[country];
    try {
      for (const key of m.keysFor(code)) {
        const id = await codeToId(country, key);
        if (!id || found.some((f) => f.country === country && f.med.id === id)) continue;
        const med = await medicine(country, id);
        if (med) found.push({ country, med, key, code });
      }
    } catch {
      failed.push(country);
    }
    if (m.owns(code) && found.length) return found;
  }
  if (found.length) {
    if (failed.length) onUnread(failed);
    return found;
  }
  // A pack newer than the published index: ask the live API of the country that owns the code.
  for (const country of order) {
    const m = REGISTRY[country];
    if (!m.liveLookup || !m.owns(code)) continue;
    const keys = m.keysFor(code);
    try {
      const med = await m.liveLookup(keys);
      if (med) return [{ country, med, key: keys[0] ?? "", code }];
    } catch {
      failed.push(country);
    }
  }
  if (failed.length) throw new Unreachable([...new Set(failed)]);
  return [];
}

const named = (c: ParsedCode) => Boolean(c.gtin || c.pzn);
const details = (c: ParsedCode) => [c.lot, c.expiry, c.serial].filter(Boolean).length;

/** Two codes of one box: the same pack, and no lot, expiry or serial number that says otherwise. */
const sameBox = (a: Resolved, b: Resolved): boolean =>
  a.country === b.country &&
  a.med.id === b.med.id &&
  a.key === b.key &&
  (["lot", "expiry", "serial"] as const).every(
    (k) => !a.code[k] || !b.code[k] || a.code[k] === b.code[k],
  );

/** Whether a code can be looked up at all. */
export const isMedicineCode = (c: ParsedCode | null): c is ParsedCode =>
  Boolean(c && (named(c) || c.digits));

/**
 * Every medicine of the codes in one picture. A box often has two codes (a
 * barcode and a DataMatrix): one medicine then, with the lot and expiry of the
 * code that has them. Two boxes give two results, of one medicine too when their
 * lots, expiries or serial numbers differ. Bare digits next to a real pack code are
 * something else printed there, and are left out.
 */
export async function resolveCodes(
  codes: ParsedCode[],
  scope: Scope,
  available: CountryId[],
  onUnread: OnUnread = () => {},
): Promise<Resolved[]> {
  const sure = codes.filter(named);
  const out: Resolved[] = [];
  let failure: unknown = null;
  const unread = new Set<CountryId>();
  const missed: OnUnread = (countries) => {
    for (const c of countries) unread.add(c);
  };
  for (const code of (sure.length ? sure : codes).toSorted((a, b) => details(b) - details(a))) {
    try {
      for (const r of await resolveCode(code, scope, available, missed))
        if (!out.some((x) => sameBox(x, r))) out.push(r);
    } catch (err) {
      failure = err;
      if (err instanceof Unreachable) missed(err.countries);
    }
  }
  if (!out.length && failure) throw failure;
  if (unread.size) onUnread([...unread]);
  return out;
}

/** An expiry as printed: a month means its last day, as on the box; anything unreal is dropped. */
export function printedExpiry(text: string): string | undefined {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(text.trim());
  if (!m) return undefined;
  const lastDay = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
  const day = `${m[1]}-${m[2]}-${m[3] ?? String(lastDay).padStart(2, "0")}`;
  return isDay(day) ? day : undefined;
}
