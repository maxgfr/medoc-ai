import { describe, expect, test } from "bun:test";
import {
  CATALOGS,
  type Catalog,
  createTranslator,
  initialLocale,
  LOCALES,
  type Locale,
  lookup,
  type Message,
} from "./index";

function flatten(catalog: Catalog): Map<string, Message> {
  const out = new Map<string, Message>();
  for (const [ns, table] of Object.entries(catalog)) {
    for (const [k, m] of Object.entries(table as Record<string, Message>)) out.set(`${ns}.${k}`, m);
  }
  return out;
}

const placeholders = (m: Message) =>
  [
    ...new Set(
      (typeof m === "string" ? [m] : [m.one, m.other]).flatMap((s) =>
        [...s.matchAll(/\{(\w+)\}/g)].map((x) => x[1]),
      ),
    ),
  ].sort();

describe("catalogs", () => {
  const source = flatten(CATALOGS.en);
  test("fr has the same keys, kinds and placeholders as en", () => {
    const fr = flatten(CATALOGS.fr);
    expect([...fr.keys()].sort()).toEqual([...source.keys()].sort());
    for (const [key, m] of source) {
      const other = fr.get(key);
      expect([key, typeof other]).toEqual([key, typeof m]);
      if (other) expect([key, placeholders(other)]).toEqual([key, placeholders(m)]);
    }
  });

  test("no empty text", () => {
    for (const c of Object.values(CATALOGS))
      for (const [key, m] of flatten(c))
        for (const s of typeof m === "string" ? [m] : [m.one, m.other])
          expect([key, s.trim().length > 0]).toEqual([key, true]);
  });

  test("what goes to the AI provider or to openFDA is said, in every language", () => {
    const said: Record<Locale, Record<string, RegExp[]>> = {
      en: {
        "settings.backupIntro": [/questions/, /names/, /photo/, /openFDA/],
        "settings.aiIntro": [/what you ask/, /names/, /photos/],
        "scan.photoHint": [/photo is sent/],
        "inter.intro": [/names .* are sent/],
        "ai.askSent": [/question .* sent/],
      },
      fr: {
        "settings.backupIntro": [/questions/, /noms/, /photo/, /openFDA/],
        "settings.aiIntro": [/ce que vous demandez/, /noms/, /photos/],
        "scan.photoHint": [/photo est envoyée/],
        "inter.intro": [/noms .* sont envoyés/],
        "ai.askSent": [/question .* envoyées/],
      },
    };
    for (const locale of LOCALES)
      for (const [key, patterns] of Object.entries(said[locale]))
        for (const p of patterns)
          expect(`${locale} ${key}: ${lookup(CATALOGS[locale], key)}`).toMatch(p);
  });

  test("plurals and numbers follow the language", () => {
    const fr = createTranslator("fr");
    expect(fr("home.alerts", { count: 1 })).toBe("1 point demande votre attention");
    expect(fr("home.alerts", { count: 1500 })).toMatch(
      /^1\s500 points demandent votre attention$/u,
    );
    expect(createTranslator("en")("home.alerts", { count: 2 })).toBe("2 things need attention");
  });

  test("locale: what the address asks for, else the stored choice, else English", () => {
    expect(initialLocale(null, "fr")).toBe("fr");
    expect(initialLocale(null, "en")).toBe("en");
    expect(initialLocale(null, "de")).toBe("en");
    expect(initialLocale(null, null)).toBe("en");
    expect(initialLocale("fr", "en")).toBe("fr");
    expect(initialLocale("de", "fr")).toBe("fr");
  });
});
