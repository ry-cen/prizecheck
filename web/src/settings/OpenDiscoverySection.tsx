import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  getDiscovery,
  SocialError,
  type DiscoverySettings,
  type SetDiscovery,
} from "../social_generated";
import { useReadOnEveryShow } from "../shell/keptRead";
import { Button } from "../ui/Button";
import { TextField } from "../ui/TextField";
import {
  ACCOUNT_SUSPENDED_NOTE,
  changesLeft,
  DISCOVERY_CREDIT,
  DISCOVERY_HEADING,
  DISCOVERY_HELP,
  DISCOVERY_LOAD_FAILED,
  DISCOVERY_OFF,
  DISCOVERY_ON,
  DISCOVERY_REMOVED,
  discoveryMessage,
  ZIP_LABEL,
  ZIP_SAVE,
  ZIP_SAVED,
} from "./discoveryMessages";
import { useDiscoverySaved, useSaveDiscovery } from "./discoverySaves";
import { useSettingsSectionSettled } from "./settingsNavigation";
import { FoldedSection } from "./FoldedSection";

type Load =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; settings: DiscoverySettings };

const isBlocked = ({ status }: DiscoverySettings) =>
  status === "removed" || status === "suspended";

/**
 * Settings › Open discovery (Trading #297, Stage 2 spec "Open discovery switch"). The switch lets collectors who are
 * not Friends find the collector by zip code; the section holds the collector's own zip, how many zip changes are
 * left today, the sentence for a removed or suspended account, and the GeoNames credit. It shows nothing about other
 * collectors, no radius and no distances. Find Trades can change the setting too, so it is read each time the page is
 * shown and taken from each save; a zip code the collector is typing stays.
 */
export function OpenDiscoverySection({
  active,
  onDirtyChange,
}: {
  active: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const helpId = useId();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  useSettingsSectionSettled("open-discovery", load.kind !== "loading");
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [saved, setSaved] = useState("");

  const currentDraft = useRef(draft);
  currentDraft.current = draft;
  const savedZip = load.kind === "ready" ? (load.settings.zip ?? "") : "";
  const pendingZip = useRef(false);
  const edits = useRef(0);
  const dirty =
    load.kind === "ready" && (draft !== savedZip || pendingZip.current);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  function apply(settings: DiscoverySettings) {
    // The last save's own words stand only while the setting they describe does.
    if (load.kind === "ready" && load.settings.status !== settings.status) {
      setNotice("");
      setSaved("");
    }
    setLoad({ kind: "ready", settings });
    // While a zip code is being saved, `save` decides what the field shows. A removed or suspended account has no field,
    // so nothing typed can stay unsaved.
    if (
      load.kind !== "ready" ||
      isBlocked(settings) ||
      (!pendingZip.current && draft === savedZip)
    )
      setDraft(settings.zip ?? "");
  }
  const latest = useRef(apply);
  latest.current = apply;
  const generation = useRef(0);
  function read(quiet: boolean) {
    const mine = ++generation.current;
    getDiscovery().then(
      (settings) => {
        if (mine === generation.current) latest.current(settings);
      },
      () => {
        if (mine !== generation.current) return;
        setLoad((current) =>
          quiet && current.kind === "ready" ? current : { kind: "failed" }
        );
      }
    );
  }
  useEffect(() => {
    read(false);
    return () => {
      generation.current++;
    };
  }, []);
  useReadOnEveryShow(active, () => read(true));
  const saveDiscovery = useSaveDiscovery();
  useDiscoverySaved((settings) => {
    // A read sent before the save may answer with the old setting.
    generation.current++;
    apply(settings);
  });

  async function save(body: SetDiscovery, done: string) {
    if (pending) return;
    const submitted = currentDraft.current;
    const submittedEdits = edits.current;
    pendingZip.current = body.zip !== undefined;
    setPending(true);
    setNotice("");
    setSaved("");
    try {
      const settings = await saveDiscovery(body);
      if (
        edits.current === submittedEdits &&
        (body.zip !== undefined || submitted === savedZip)
      )
        setDraft(settings.zip ?? "");
      setSaved(done);
    } catch (cause) {
      if (
        cause instanceof SocialError &&
        (cause.code === "DISCOVERY_UNAVAILABLE" ||
          cause.code === "ACCOUNT_SUSPENDED")
      )
        read(false);
      else setNotice(discoveryMessage(cause));
    } finally {
      pendingZip.current = false;
      setPending(false);
    }
  }

  const folded = (summary: string, body: ReactNode) => (
    <FoldedSection
      section="open-discovery"
      title={DISCOVERY_HEADING}
      summary={summary}
    >
      {body}
    </FoldedSection>
  );

  if (load.kind === "loading") return folded("Loading…", null);
  if (load.kind === "failed")
    return folded(
      "Couldn't load",
      <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className="m-0 text-body text-danger">
          {DISCOVERY_LOAD_FAILED}
        </p>
        <Button
          onClick={() => {
            setLoad({ kind: "loading" });
            read(false);
          }}
        >
          Retry
        </Button>
      </div>
    );

  const { settings } = load;
  const blocked = isBlocked(settings);
  const trimmed = draft.trim();

  const summary = dirty
    ? "Unsaved changes"
    : blocked
      ? "Not available"
      : settings.status === "on"
        ? "On"
        : "Off";

  return folded(
    summary,
    <>
      <p id={helpId} className="m-0 text-meta text-text-muted">
        {DISCOVERY_HELP}
      </p>
      {blocked && (
        <p className="m-0 text-body text-text">
          {settings.status === "suspended"
            ? ACCOUNT_SUSPENDED_NOTE
            : DISCOVERY_REMOVED}
        </p>
      )}
      <div className="flex flex-col gap-1 rounded-panel border border-border bg-surface px-4 py-3">
        <label className="flex min-h-control cursor-pointer items-center gap-2 text-body font-medium text-text phone:min-h-tap">
          <input
            type="checkbox"
            role="switch"
            className="m-0 size-4 shrink-0 accent-accent"
            aria-describedby={helpId}
            aria-busy={pending || undefined}
            checked={settings.status === "on"}
            disabled={blocked || pending}
            onChange={(event) => {
              if (event.currentTarget.checked) {
                const body: SetDiscovery = { enabled: true };
                if (trimmed !== "" && trimmed !== settings.zip)
                  body.zip = trimmed;
                void save(body, DISCOVERY_ON);
              } else void save({ enabled: false }, DISCOVERY_OFF);
            }}
          />
          {DISCOVERY_HEADING}
        </label>
      </div>
      {!blocked && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void save({ zip: trimmed }, ZIP_SAVED);
          }}
        >
          <TextField
            label={ZIP_LABEL}
            inputMode="numeric"
            autoComplete="postal-code"
            maxLength={10}
            value={draft}
            onChange={(event) => {
              edits.current += 1;
              setDraft(event.currentTarget.value);
            }}
          />
          <Button
            type="submit"
            disabled={pending || trimmed === "" || trimmed === settings.zip}
          >
            {ZIP_SAVE}
          </Button>
        </form>
      )}
      {settings.zip && !blocked && (
        <p className="m-0 text-meta text-text-muted">
          {changesLeft(settings.zip_changes_left)}
        </p>
      )}
      {notice && (
        <p role="alert" className="m-0 text-meta text-danger">
          {notice}
        </p>
      )}
      {saved && (
        <p role="status" className="m-0 text-meta text-text-muted">
          {saved}
        </p>
      )}
      <p className="m-0 text-meta text-text-muted">{DISCOVERY_CREDIT}</p>
    </>
  );
}
