"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { Quoted } from "@/lib/raw-fields";
import { callFromHash, rawHash, sheetBody, sheetHeader, type SheetCall } from "@/lib/raw-sheet";

import styles from "./raw-sheet.module.css";

/** One request to open the sheet: the call, its stored document, what the row quoted, and which row asked. */
export type SheetRequest = { call: SheetCall; doc: unknown; quoted: Quoted; about: string | null; url: string };

/** Opens one call, or a set of calls (a searched window's searches) at the given one. */
type Opener = (request: SheetRequest, set?: readonly SheetRequest[]) => void;
const OpenerContext = createContext<Opener | null>(null);

/** The sheet opener, or null outside a receipt (then a raw link opens the file in a new tab). */
export const useRawSheet = () => useContext(OpenerContext);

/** The stored document as a file, for "Open as file" and for links outside the sheet. */
export function openAsFile(doc: unknown) {
  const blob = new Blob([`${JSON.stringify(doc, null, 2)}\n`], { type: "application/json" });
  const href = URL.createObjectURL(blob);
  window.open(href, "_blank", "noopener");
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

type Shown = { items: readonly SheetRequest[]; index: number; scope: string | null };
/** A `#raw=` call the page cannot open yet, and the receipt it belongs to (null: set before any trace started). */
type Wanted = { callId: string; scope: string | null };

const clearHash = () => {
  if (callFromHash(location.hash)) history.replaceState(null, "", location.pathname + location.search);
};

/**
 * Holds the one raw-call sheet for a receipt, and keeps it in step with `#raw=<call_id>` in the address, so the back
 * button reopens a call. A hash whose call has not streamed yet waits for it, through the end of the trace.
 *
 * - `resolve` turns a call id into a request once its stored document is on the page.
 * - `scope` is the receipt on screen; a waiting hash only ever opens a call of the receipt it was set on.
 * - `carry`: a hash set before any trace (a reload) may open on the first trace, because an offline trace's call
 *   ids repeat run to run. A live trace's would not, so there it is dropped.
 * - `settled`: the trace has ended, so a call that is still missing never will arrive.
 */
export function RawSheetProvider({
  children,
  resolve,
  scope,
  carry,
  settled,
}: {
  children: ReactNode;
  resolve: (callId: string) => SheetRequest | null;
  scope: string | null;
  carry: boolean;
  settled: boolean;
}) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [wanted, setWanted] = useState<Wanted | null>(null);
  // Bumped whenever the page lets go of a `#raw=` it can no longer open; an effect then clears the address.
  const [clears, setClears] = useState(0);
  const scopeRef = useRef(scope);
  useLayoutEffect(() => {
    scopeRef.current = scope;
  });

  // Derived during render, so a waiting hash opens in the same pass its document arrives in.
  const current = shown?.items[shown.index]?.call.call_id ?? null;
  if (shown && shown.scope !== scope) {
    // A new trace replaced the receipt; a sheet over the old one goes with it.
    setShown(null);
    setClears((n) => n + 1);
  } else if (wanted && wanted.callId === current) {
    setWanted(null);
  } else if (wanted && wanted.scope !== scope) {
    if (wanted.scope === null && carry) setWanted({ ...wanted, scope });
    else {
      setWanted(null);
      setClears((n) => n + 1);
    }
  } else if (wanted && scope !== null) {
    const request = resolve(wanted.callId);
    if (request) {
      setShown({ items: [request], index: 0, scope });
      setWanted(null);
    } else if (settled) {
      setWanted(null);
      setClears((n) => n + 1);
    }
  }

  useEffect(() => {
    if (clears > 0 && !shown) clearHash();
  }, [clears, shown]);

  const open = useCallback<Opener>((request, set) => {
    const items = set && set.length > 0 ? set : [request];
    const index = Math.max(0, items.findIndex((r) => r.call.call_id === request.call.call_id));
    setShown({ items, index, scope: scopeRef.current });
    setWanted(null);
    if (location.hash !== rawHash(request.call.call_id)) history.pushState(null, "", rawHash(request.call.call_id));
  }, []);

  // The address leads: on load, back and forward, and a typed hash.
  useEffect(() => {
    const sync = () => {
      const id = callFromHash(location.hash);
      setShown((now) => (id && now?.items[now.index]?.call.call_id === id ? now : null));
      setWanted(id ? { callId: id, scope: scopeRef.current } : null);
    };
    sync();
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, []);

  const close = useCallback(() => {
    setShown(null);
    setWanted(null);
    clearHash();
  }, []);

  const step = useCallback((index: number) => {
    setShown((now) => {
      if (!now || !now.items[index]) return now;
      history.replaceState(null, "", rawHash(now.items[index].call.call_id));
      return { ...now, index };
    });
  }, []);

  return (
    <OpenerContext.Provider value={open}>
      {children}
      {shown && shown.scope === scope ? <Sheet key={shown.items[0]!.call.call_id} items={shown.items} index={shown.index} onStep={step} onClose={close} /> : null}
    </OpenerContext.Provider>
  );
}

const REDUCE = "(prefers-reduced-motion: reduce)";

function Sheet({ items, index, onStep, onClose }: { items: readonly SheetRequest[]; index: number; onStep: (index: number) => void; onClose: () => void }) {
  const request = items[index]!;
  const ref = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [leaving, setLeaving] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const head = useMemo(() => sheetHeader(request.call, request.doc), [request]);
  const body = useMemo(() => sheetBody(request.doc, request.call.endpoint, request.quoted), [request]);

  // Focus moves in on open (to Close) and back to the link that opened it when the sheet goes. A layout effect, before
  // the scroll below: a dialog that is not shown yet has no size to scroll by.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) dialog.showModal();
    return () => returnTo?.focus();
  }, []);

  // Open at the first line the row quotes, and again for each call in a set.
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const mark = el.querySelector<HTMLElement>("[data-mark]");
    el.scrollTop = 0;
    if (mark) el.scrollTop = Math.max(0, mark.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientHeight / 3);
  }, [request]);

  const leave = useCallback(() => {
    if (leaving) return;
    if (window.matchMedia(REDUCE).matches) return onClose();
    setLeaving(true);
  }, [leaving, onClose]);

  const marks = body.kind === "lines" ? new Map(body.view.highlights.map((h) => [h.line, h.ranges])) : null;

  return (
    <dialog
      ref={ref}
      className={styles.sheet}
      aria-labelledby="raw-sheet-what"
      aria-describedby="raw-sheet-about"
      data-leaving={leaving ? true : undefined}
      onCancel={(e) => {
        e.preventDefault();
        leave();
      }}
      // A browser may still close it on a second Escape; keep the page's state in step.
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) leave();
      }}
      onAnimationEnd={(e) => {
        if (leaving && e.target === e.currentTarget) onClose();
      }}
    >
      <div className={styles.inner}>
        <header className={styles.head}>
          <div className={styles.top}>
            <p id="raw-sheet-about" className={styles.eyebrow}>
              {request.about ? `Raw subnet call behind “${request.about}”` : "Raw subnet call"}
            </p>
            <button type="button" className={styles.close} onClick={leave} autoFocus>
              Close
            </button>
          </div>
          <h2 id="raw-sheet-what" className={styles.what}>
            {head.what}
          </h2>
          <dl className={styles.facts}>
            <div>
              <dt>Where</dt>
              <dd>{head.where}</dd>
            </div>
            {head.asked.length > 0 ? (
              <div>
                <dt>Asked</dt>
                <dd>
                  {head.asked.map(([k, v]) => (
                    <span key={`${k}=${v}`} className={styles.param}>
                      <span className={styles.paramKey}>{k}</span> {v}
                    </span>
                  ))}
                </dd>
              </div>
            ) : null}
            <div>
              <dt>When</dt>
              <dd>{head.when}</dd>
            </div>
            {head.cost ? (
              <div>
                <dt>Cost</dt>
                <dd className={styles.mono}>{head.cost}</dd>
              </div>
            ) : null}
            <div>
              <dt>Call</dt>
              <dd className={styles.mono}>
                {head.call}
                {head.status ? ` · ${head.status}` : ""}
              </dd>
            </div>
          </dl>
          <div className={styles.actions}>
            <button type="button" className={styles.action} onClick={() => openAsFile(request.doc)}>
              Open as file <span aria-hidden="true">↗</span>
            </button>
            <button
              type="button"
              className={styles.action}
              onClick={() => {
                void navigator.clipboard?.writeText(new URL(request.url, location.href).href).then(() => setCopied(request.call.call_id));
              }}
            >
              {copied === request.call.call_id ? "Link copied" : "Copy link to this call"}
            </button>
          </div>
          {items.length > 1 ? (
            <div className={styles.set}>
              <p aria-live="polite">
                Call {index + 1} of {items.length}
              </p>
              <button type="button" className={styles.action} disabled={index === 0} onClick={() => onStep(index - 1)}>
                Previous
              </button>
              <button type="button" className={styles.action} disabled={index === items.length - 1} onClick={() => onStep(index + 1)}>
                Next
              </button>
            </div>
          ) : null}
        </header>
        <div ref={bodyRef} className={styles.body} tabIndex={0} aria-label="Stored response">
          {body.kind === "none" ? <p className={styles.note}>{body.reason}</p> : null}
          {body.kind === "plain" ? (
            <>
              <p className={styles.note}>Over 200 KB, so shown without highlights. Open as file to search it.</p>
              <pre className={styles.code}>{body.text}</pre>
            </>
          ) : null}
          {body.kind === "lines" ? (
            <>
              {!body.view.mapped ? <p className={styles.note}>No fields highlighted for this endpoint yet.</p> : null}
              {body.view.mapped && body.view.highlights.length === 0 ? <p className={styles.note}>Nothing on this row is quoted from this call.</p> : null}
              {body.view.highlights.length > 0 ? <p className={styles.note}>Highlighted: the fields this row quotes.</p> : null}
              <pre className={styles.code}>
                {body.view.lines.map((line, i) => {
                  const ranges = marks?.get(i);
                  if (!ranges) return <span key={i} className={styles.line}>{`${line.text}\n`}</span>;
                  return (
                    <span key={i} className={styles.line} data-mark>
                      <Underlined text={line.text} ranges={ranges} />
                      {"\n"}
                    </span>
                  );
                })}
              </pre>
            </>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}

function Underlined({ text, ranges }: { text: string; ranges: [number, number][] }) {
  const parts: ReactNode[] = [];
  let at = 0;
  [...ranges].sort((a, b) => a[0] - b[0]).forEach(([s, e], i) => {
    if (s < at) return;
    parts.push(text.slice(at, s));
    parts.push(
      <span key={i} className={styles.quoted}>
        {text.slice(s, e)}
      </span>,
    );
    at = e;
  });
  parts.push(text.slice(at));
  return parts;
}
