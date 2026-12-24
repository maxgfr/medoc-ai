/**
 * The scanner: the camera reads the box's DataMatrix or barcode; a code can be
 * typed; a photo is searched for a code, then read by the AI model when there
 * is none, and the person picks the medicine among the matches.
 */
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { type ParsedCode, parseCode } from "../../shared/codes/gs1";
import { gelbeListeUrl } from "../../shared/countries/de/parse";
import type { CountryId } from "../../shared/schema";
import { preparePhoto } from "../ai/image";
import { type BoxReading, readBox } from "../ai/medical";
import { loadLlmSettings, savedSettings } from "../ai/settings";
import { germany } from "../countries/de";
import { countryModule, inScope } from "../countries/registry";
import { type Hit, searchCountries } from "../data/repo";
import { formatDate } from "../i18n";
import { useLocale, useT } from "../i18n/react";
import { detectIn } from "../scan/detector";
import {
  isMedicineCode,
  printedExpiry,
  type Resolved,
  resolveCodes,
  Unreachable,
} from "../scan/resolve";
import { Button, ExternalLink, Field, Icon, Notice, PageTitle, Spinner } from "./kit";
import { go, href, type ScanInfo } from "./router";
import { useApp } from "./state";

type Camera = "starting" | "on" | "denied" | "none" | "off";

function infoOf(code: ParsedCode, key?: string): ScanInfo {
  const c = key || code.gtin || code.pzn;
  return {
    ...(c ? { code: c } : {}),
    ...(code.lot ? { lot: code.lot } : {}),
    ...(code.expiry ? { expiry: code.expiry } : {}),
    ...(code.serial ? { serial: code.serial } : {}),
  };
}

/** A medicine to pick, with what was read on the box. */
interface Candidate extends Pick<Hit, "country" | "id" | "name" | "holder"> {
  scan?: ScanInfo;
}

const candidateOf = (r: Resolved, scan: ScanInfo | undefined): Candidate => ({
  country: r.country,
  id: r.med.id,
  name: r.med.name,
  ...(r.med.holder ? { holder: r.med.holder } : {}),
  ...(scan ? { scan } : {}),
});

export function Scan() {
  const t = useT();
  const locale = useLocale();
  const { scope, available } = useApp();
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [camera, setCamera] = useState<Camera>("starting");
  const [torch, setTorch] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{
    tone: "error" | "warn";
    text: string;
    /** For a German PZN the open data does not cover: where to look it up. */
    lookup?: string;
  } | null>(null);
  const [manual, setManual] = useState("");
  const [reading, setReading] = useState<BoxReading | null>(null);
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const handled = useRef(false);
  /** False once the page is left: a slow answer must not pull the person back. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const stop = useCallback(() => {
    for (const track of stream.current?.getTracks() ?? []) track.stop();
    stream.current = null;
  }, []);

  /** A match while some indexes were not read may not be the only one: the person checks it. */
  const warnUnread = useCallback(
    (countries: CountryId[]) =>
      setMessage({
        tone: "warn",
        text: t("scan.partial", {
          countries: countries.map((c) => t(`country.${c}`)).join(", "),
        }),
      }),
    [t],
  );

  const lookup = useCallback(
    async (raws: string[]) => {
      const codes = raws.map((raw) => parseCode(raw)).filter(isMedicineCode);
      const code = codes[0];
      setCandidates(null);
      setReading(null);
      if (!code) {
        setMessage({ tone: "warn", text: t("scan.notMedicine") });
        handled.current = false;
        return;
      }
      setBusy(
        t("scan.looking", {
          code: code.pzn ? `PZN ${code.pzn}` : (code.gtin ?? code.digits ?? ""),
        }),
      );
      setMessage(null);
      try {
        const unread: CountryId[] = [];
        const found = await resolveCodes(codes, scope, available, (c) => unread.push(...c));
        if (!here.current) return;
        const only = found[0];
        if (only && found.length === 1 && !unread.length) {
          stop();
          go({
            name: "med",
            country: only.country,
            id: only.med.id,
            scan: infoOf(only.code, only.key),
          });
          return;
        }
        if (only) {
          if (unread.length) warnUnread(unread);
          setCandidates(found.map((r) => candidateOf(r, infoOf(r.code, r.key))));
          return;
        }
        const pzn = germany.keysFor(code)[0];
        setMessage(
          pzn
            ? { tone: "warn", text: t("scan.pznNotFound", { pzn }), lookup: gelbeListeUrl(pzn) }
            : {
                tone: "warn",
                text: t("scan.notFound", {
                  countries: available.map((c) => t(`country.${c}`)).join(", "),
                }),
              },
        );
      } catch (err) {
        setMessage(
          err instanceof Unreachable
            ? {
                tone: "error",
                text: t("scan.unreachable", {
                  countries: err.countries.map((c) => t(`country.${c}`)).join(", "),
                }),
              }
            : { tone: "error", text: t("common.error") },
        );
      } finally {
        setBusy(null);
        handled.current = false;
      }
    },
    [scope, available, stop, t, warnUnread],
  );

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: string[] = [];
    let empty = 0;
    void (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCamera("none");
        return;
      }
      try {
        const s = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });
        if (!live) {
          for (const tr of s.getTracks()) tr.stop();
          return;
        }
        stream.current = s;
        const v = video.current;
        if (!v) return;
        v.srcObject = s;
        await v.play().catch(() => {});
        setCamera("on");
        const track = s.getVideoTracks()[0];
        const caps = track?.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean };
        if (caps?.torch) setTorch(false);
        const tick = async () => {
          if (!live) return;
          if (!handled.current && v.readyState >= 2) {
            try {
              const raws = await detectIn(v);
              // Out of view for two seconds: shown again, the box is looked up again.
              empty = raws.length ? 0 : empty + 1;
              if (empty > 8) last = [];
              // The same boxes, or only some of them, still in view: their answer is on screen.
              if (raws.some((raw) => !last.includes(raw)) && !handled.current) {
                last = raws;
                handled.current = true;
                navigator.vibrate?.(60);
                await lookup(raws);
              }
            } catch {}
          }
          timer = setTimeout(tick, 220);
        };
        void tick();
      } catch (err) {
        if (!live) return;
        setCamera(
          err instanceof DOMException && err.name === "NotAllowedError" ? "denied" : "none",
        );
      }
    })();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      stop();
    };
  }, [lookup, stop]);

  async function toggleTorch() {
    const track = stream.current?.getVideoTracks()[0];
    if (!track || torch === null) return;
    await track
      .applyConstraints({ advanced: [{ torch: !torch } as MediaTrackConstraintSet] })
      .catch(() => {});
    setTorch(!torch);
  }

  function submitManual(e: FormEvent) {
    e.preventDefault();
    if (manual.trim()) void lookup([manual.trim()]);
  }

  async function photo(file: File) {
    // The camera waits: the photo is what is being looked up.
    handled.current = true;
    setMessage(null);
    setCandidates(null);
    setReading(null);
    setBusy(t("scan.reading"));
    try {
      // A code in the photo first: no model needed.
      const bitmap = await createImageBitmap(file);
      const raws = await detectIn(bitmap).catch(() => []);
      bitmap.close();
      if (raws.length) {
        setBusy(null);
        await lookup(raws);
        return;
      }
      await loadLlmSettings();
      const settings = savedSettings();
      if (!settings) {
        setMessage({ tone: "warn", text: t("scan.photoNeedsAi") });
        return;
      }
      const prepared = await preparePhoto(file);
      const read = await readBox({ settings, t }, prepared.model);
      setReading(read);
      // A model can misread a digit: what it read only makes a list, and the person picks.
      const scan = scanInfoFromReading(read);
      const codes = read.codes.map((c) => parseCode(c)).filter(isMedicineCode);
      const unread = new Set<CountryId>();
      const missed = (list: CountryId[]) => {
        for (const c of list) unread.add(c);
      };
      const byCode = codes.length
        ? await resolveCodes(codes, scope, available, missed).catch((err: unknown): Resolved[] => {
            if (!(err instanceof Unreachable)) throw err;
            missed(err.countries);
            return [];
          })
        : [];
      const countries = inScope(scope, available);
      const search = (q: string) =>
        searchCountries(countries, q, {
          live: true,
          limit: 8,
          liveSearch: (c, text) => countryModule(c).liveSearch?.(text),
        }).then((r) => {
          missed(r.failed);
          return r.hits;
        });
      const query = [read.name, read.strength].filter(Boolean).join(" ");
      let hits = query ? await search(query) : [];
      if (!hits.length && read.name) hits = await search(read.name);
      if (!here.current) return;
      const found = [
        ...byCode.map((r) => candidateOf(r, { ...scan, code: r.key, ai: true })),
        ...hits
          .filter((h) => !byCode.some((r) => r.country === h.country && r.med.id === h.id))
          .map((h) => ({ ...h, ...(scan ? { scan } : {}) })),
      ];
      if (unread.size)
        setMessage({
          tone: "warn",
          text: t("search.failed", {
            countries: [...unread].map((c) => t(`country.${c}`)).join(", "),
          }),
        });
      // "Nothing matches" is only said when every index was read.
      setCandidates(found.length || !unread.size ? found : null);
    } catch (err) {
      setMessage({ tone: "error", text: err instanceof Error ? err.message : t("common.error") });
    } finally {
      setBusy(null);
      handled.current = false;
    }
  }

  const scanInfoFromReading = (r: BoxReading): ScanInfo | undefined => {
    const expiry = printedExpiry(r.expiry);
    return r.lot || expiry
      ? { ...(r.lot ? { lot: r.lot } : {}), ...(expiry ? { expiry } : {}), ai: true }
      : undefined;
  };
  const readExpiry = reading ? printedExpiry(reading.expiry) : undefined;

  return (
    <div className="grid gap-4">
      <PageTitle title={t("scan.title")} />
      <div className="relative aspect-[3/4] overflow-hidden rounded-2xl bg-stone-900 sm:aspect-video">
        <video
          ref={video}
          className="size-full object-cover"
          playsInline
          muted
          aria-label={t("scan.point")}
        />
        {camera === "on" ? (
          <>
            <div className="scan-frame pointer-events-none absolute top-1/2 left-1/2 size-56 -translate-x-1/2 -translate-y-1/2 rounded-2xl border-2 border-white/90" />
            <p className="absolute inset-x-0 bottom-3 px-4 text-center text-sm text-white drop-shadow">
              {t("scan.point")}
            </p>
            {torch !== null ? (
              <button
                type="button"
                onClick={() => void toggleTorch()}
                aria-pressed={torch}
                className="absolute top-3 right-3 flex items-center gap-1 rounded-full bg-black/50 px-3 py-1.5 text-xs font-semibold text-white"
              >
                <Icon name="torch" className="size-4" />
                {t("scan.torch")}
              </button>
            ) : null}
          </>
        ) : (
          <div className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-stone-200">
            {camera === "starting" ? (
              <span className="flex items-center gap-2">
                <Spinner /> {t("scan.starting")}
              </span>
            ) : camera === "denied" ? (
              t("scan.denied")
            ) : (
              t("scan.noCamera")
            )}
          </div>
        )}
        {busy ? (
          <div className="absolute inset-0 grid place-items-center bg-black/60 text-sm text-white">
            <span className="flex items-center gap-2">
              <Spinner /> {busy}
            </span>
          </div>
        ) : null}
      </div>

      {message ? (
        <Notice tone={message.tone}>
          {message.text}
          {message.lookup ? (
            <>
              {" "}
              <ExternalLink href={message.lookup}>{t("med.linkLookup")}</ExternalLink>
            </>
          ) : null}
        </Notice>
      ) : null}

      {candidates?.length ? (
        <section className="card grid gap-1" aria-live="polite">
          <h2 className="label">{t("scan.candidates")}</h2>
          {candidates.map((h) => (
            <a
              key={[
                h.country,
                h.id,
                h.scan?.code,
                h.scan?.lot,
                h.scan?.expiry,
                h.scan?.serial,
              ].join()}
              href={href({
                name: "med",
                country: h.country,
                id: h.id,
                ...(h.scan ? { scan: h.scan } : {}),
              })}
              className="rounded-xl border border-stone-200 px-3 py-2 text-sm hover:border-brand-500 dark:border-stone-700"
            >
              <span className="font-medium">
                {countryModule(h.country).flag} {h.name}
              </span>
              {h.holder ? <span className="block text-xs text-stone-500">{h.holder}</span> : null}
              {/* Two boxes of one medicine differ only by this. */}
              {h.scan?.lot || h.scan?.expiry || h.scan?.serial ? (
                <span className="block text-xs text-stone-500">
                  {[
                    h.scan.lot ? t("scan.lot", { lot: h.scan.lot }) : "",
                    h.scan.expiry
                      ? t("scan.expires", { date: formatDate(locale, h.scan.expiry) })
                      : "",
                    h.scan.serial ? `${t("cabinet.serial")} ${h.scan.serial}` : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              ) : null}
            </a>
          ))}
        </section>
      ) : candidates ? (
        <Notice tone="warn">{t("scan.noCandidate")}</Notice>
      ) : null}

      <form onSubmit={submitManual} className="card grid gap-3">
        <Field label={t("scan.manual")} hint={t("scan.manualHint")}>
          <div className="flex gap-2">
            <input
              className="input font-mono"
              inputMode="text"
              autoComplete="off"
              spellCheck={false}
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              placeholder="3400935955838"
            />
            <Button type="submit" disabled={!manual.trim() || Boolean(busy)}>
              {t("scan.find")}
            </Button>
          </div>
        </Field>
      </form>

      <section className="card grid gap-3">
        <div>
          <h2 className="font-semibold">{t("scan.photo")}</h2>
          <p className="mt-1 text-sm text-stone-600 dark:text-stone-300">{t("scan.photoHint")}</p>
        </div>
        <label className="inline-flex w-fit cursor-pointer items-center gap-2 rounded-xl border border-stone-300 bg-white px-4 py-2 text-sm font-semibold hover:bg-stone-100 dark:border-stone-700 dark:bg-stone-900 dark:hover:bg-stone-800">
          <Icon name="camera" className="size-4" />
          {t("scan.photo")}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void photo(f);
            }}
          />
        </label>
        {reading?.name ? (
          <p className="text-sm text-stone-600 dark:text-stone-300">
            {t("scan.readName", {
              name: [reading.name, reading.strength, reading.form].filter(Boolean).join(" · "),
            })}
            {reading.lot ? ` · ${t("scan.lot", { lot: reading.lot })}` : ""}
            {readExpiry ? ` · ${t("scan.expires", { date: formatDate(locale, readExpiry) })}` : ""}
          </p>
        ) : null}
      </section>
    </div>
  );
}
