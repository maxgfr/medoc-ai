import { useEffect, useRef, useState } from "react";
import { useLocale, useT } from "../i18n/react";
import { sync } from "../sync/switch";
import { Button, Notice } from "./kit";

/**
 * A copy on a storage of the person's own: localkeep's panel, in the app's colors (`styles.css`).
 * Nothing of it is loaded before it is asked for.
 */
export function SyncPanel() {
  const t = useT();
  const locale = useLocale();
  const [open, setOpen] = useState(sync.isSetUp);
  const [failed, setFailed] = useState(false);
  const parent = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    let unmount = () => {};
    sync.load().then(
      ({ keep, mountPanel }) => {
        if (active && parent.current)
          unmount = mountPanel(parent.current, keep, {
            heading: 3,
            files: false,
            lang: locale,
            // A record does not say when it was changed: which one shows is not a matter of date.
            messages: { asideHint: t("sync.asideHint") },
          });
      },
      () => {
        if (!active) return;
        setFailed(true);
        setOpen(false);
      },
    );
    return () => {
      active = false;
      unmount();
    };
  }, [open, locale, t]);

  return (
    <div className="grid gap-3 border-t border-stone-200 pt-4 dark:border-stone-800">
      {!open ? (
        <>
          <h3 className="font-semibold">{t("sync.title")}</h3>
          <p className="text-sm text-stone-600 dark:text-stone-300">{t("sync.intro")}</p>
          <Button
            variant="secondary"
            className="w-fit"
            onClick={() => {
              setFailed(false);
              setOpen(true);
            }}
          >
            {t("sync.setUp")}
          </Button>
        </>
      ) : null}
      {failed ? <Notice tone="error">{t("sync.notLoaded")}</Notice> : null}
      <div ref={parent} />
    </div>
  );
}
