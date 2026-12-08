"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";

import type { Receipt as ReceiptData } from "@headwater/core";

import { haptic } from "@/lib/haptic";
import { foldLine, type LiveLine } from "@/lib/live-line";
import {
  buildModel,
  callLabels,
  foldSummary,
  formatDay,
  formatGap,
  formatWhen,
  imageAlt,
  groupSearches,
  imageSrc,
  sampleBannerLead,
  sampleBannerStart,
  shortEndpoint,
  sampleBannerText,
  splitMark,
  thenAndNow,
  tracedImageSrc,
  timingLine,
  tracesPost,
  upstream,
  searchAnchor,
  windowLines,
  type Headline,
  type ListRow,
  type SearchLine,
} from "@/lib/receipt-list";
import { foldEvents, type ReceiptView } from "@/lib/receipt-view";
import { SPRING_R, SPRING_X, springGeometry } from "@/lib/spring";

import styles from "./receipt.module.css";
import type { TraceState } from "./use-trace";

const RAW_ROUTE = "/api/raw/";

type Raws = Record<string, unknown>;

/** A subnet call, from the finished receipt or, before it exists, from the stream. */
type CallLike = {
  call_id: string;
  endpoint: string;
  netuid: number | null;
  mode?: string | null;
  raw_response_url: string | null;
  request: { url: string; body?: unknown };
};

/** What every row needs to label and open its calls, the same while tracing and when done. */
type Ctx = { calls: readonly CallLike[]; windows: readonly { label: string; start: string }[]; raws: Raws; sample: boolean };

/** Opens the stored raw document. The stream carries it, so the link works on any server instance. */
function RawLink({ url, doc, label, children }: { url: string; doc: unknown; label?: string; children: React.ReactNode }) {
  if (!url.startsWith(RAW_ROUTE)) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      aria-label={label}
      onClick={(event) => {
        if (doc === undefined) return;
        event.preventDefault();
        const blob = new Blob([`${JSON.stringify(doc, null, 2)}\n`], { type: "application/json" });
        const href = URL.createObjectURL(blob);
        window.open(href, "_blank", "noopener");
        setTimeout(() => URL.revokeObjectURL(href), 60_000);
      }}
    >
      {children}
    </a>
  );
}

/**
 * The post's picture, small: evidence, not a gallery. A fixed box so nothing shifts while it loads; a picture
 * that does not load leaves a quiet empty box, never a broken-image icon.
 */
function Thumb({ src, alt, size }: { src: string | null; alt: string; size: "lead" | "stop" }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src) return null;
  return (
    <span className={styles.thumb} data-size={size}>
      {failed === src ? null : (
        // A plain img on purpose: these are third-party media URLs (or our own small route), not assets to optimise.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(src)} />
      )}
    </span>
  );
}

/**
 * Where a row came from, and a link to every subnet call behind it:
 * "X · SN22 Desearch · sample   GET /twitter ↗". Every call on the receipt is opened through one of these or the search list.
 */
function Provenance({ row, ctx }: { row: ListRow; ctx: Ctx }) {
  const calls = row.callIds.map((id) => ctx.calls.find((c) => c.call_id === id)).filter((c): c is CallLike => Boolean(c?.raw_response_url));
  const sample = ctx.sample || calls.some((c) => c.mode === "fixture");
  // With no call behind it, a bare "sample" says nothing the banner has not said.
  if (calls.length === 0 && !row.platform && !row.source) return null;
  const words = [row.platform, row.source, sample ? "sample" : null].filter(Boolean);
  const rowNetuid = calls[0]?.netuid ?? null;
  const labels = callLabels(calls, ctx.windows);
  return (
    <p className={styles.provenance}>
      {words.length > 0 ? <span className={styles.tags}>{words.join(" · ")}</span> : null}
      {calls.map((call, i) => {
        const full = labels.get(call.call_id) ?? call.endpoint;
        const short = shortEndpoint(full);
        return (
          <RawLink
            key={call.call_id}
            url={call.raw_response_url!}
            doc={ctx.raws[call.call_id]}
            label={`Open raw response${calls.length > 1 ? ` ${i + 1} of ${calls.length}` : ""}: ${full}${call.netuid !== null ? `, SN${call.netuid}` : ""}`}
          >
            <span title={full}>
              {call.netuid !== null && call.netuid !== rowNetuid ? `SN${call.netuid} ` : ""}
              <span className={short === full ? undefined : styles.fullPath}>
                <BreakAtSlashes text={full} />
              </span>
              {short === full ? null : <span className={styles.shortPath}>{short}</span>}
              <span aria-hidden="true" className={styles.arrow}>
                ↗
              </span>
            </span>
          </RawLink>
        );
      })}
    </p>
  );
}

const NARROW = "(max-width: 599.98px)";
const subscribeNarrow = (notify: () => void) => {
  const query = window.matchMedia(NARROW);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
};

/** True under 600 px. The receipt only renders after a trace, so the server snapshot never reaches a reader. */
const useNarrow = () =>
  useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia(NARROW).matches,
    () => false,
  );

/** On a phone the children sit behind one disclosure; on a wide screen they are plain content, and nothing is hidden. */
function Fold({ summary, children }: { summary: string | null; children: React.ReactNode }) {
  const narrow = useNarrow();
  if (!narrow || !summary) return children;
  return (
    <details className={styles.fold}>
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

/** A stop's secondary prose: how the image was matched and what we know about the picture. The figure stays in the phone summary. */
function StopNotes({ row, matchText, lead }: { row: ListRow; matchText?: string; lead?: React.ReactNode }) {
  const text = matchText ?? row.match?.text;
  return (
    <Fold summary={foldSummary(row)}>
      {lead}
      {text ? <p className={styles.evidence}>{text}</p> : null}
      {row.imageNote ? <p className={styles.evidence}>Image: {row.imageNote}</p> : null}
    </Fold>
  );
}

/** A long path wraps after a slash, never inside a word: "/sn13.v1.Sn13Service/" then "OnDemandData". */
function BreakAtSlashes({ text }: { text: string }) {
  const parts = text.split("/");
  return parts.map((part, i) => (
    <span key={i}>
      {i > 0 ? "/" : null}
      {part}
      {i < parts.length - 1 && i > 0 ? <wbr /> : null}
    </span>
  ));
}

/** Words someone else wrote, in their own voice: serif italic, in quotes, with the words the drift check found word for word underlined. */
function Said({ text, mark, className }: { text: string; mark: string | null; className: string }) {
  const parts = splitMark(text, mark);
  return (
    <p className={`${className} said-voice`}>
      “
      {parts ? (
        <>
          {parts[0]}
          <mark className={styles.mark}>{parts[1]}</mark>
          {parts[2]}
        </>
      ) : (
        text
      )}
      ”
    </p>
  );
}

/** One stop on the line: the picture, what the post said, who and when, how the image was matched, and its raw calls. */
function Stop({
  row,
  ctx,
  kicker,
  image,
  alt,
  mark = null,
  size = "stop",
}: {
  row: ListRow;
  ctx: Ctx;
  kicker?: string;
  image: string | null;
  alt: string;
  mark?: string | null;
  size?: "lead" | "stop";
}) {
  return (
    <div className={styles.stopBody} data-has-image={image ? true : undefined} data-size={size}>
      <Thumb src={image} alt={alt} size={size} />
      <div className={styles.stopText}>
        {kicker ? <p className={styles.stopLabel}>{kicker}</p> : null}
        {row.said ? <Said text={row.said} mark={mark} className={styles.said} /> : null}
        {row.who || row.when ? <p className={styles.meta}>{[row.who, row.when].filter(Boolean).join(" · ")}</p> : null}
        {!row.said && row.reason ? <p className={styles.meta}>{row.reason}</p> : null}
        <Provenance row={row} ctx={ctx} />
        <StopNotes row={row} />
      </div>
    </div>
  );
}

/** Main's alt text: which post the picture is from. */
const altFor = (row: ListRow, label?: string) => imageAlt(row.who, label);

/* ---------- the line ---------- */

type StopStatus = "checking" | "confirmed" | "headwater" | "traced" | "window";
type Reach = "solid" | "open";

type RiverItem = { key: string; kind: "stop" | "gap"; status?: StopStatus; reach: Reach; content: ReactNode; seed?: string };

/** A stop on the line before gap rows are added: where it sits in time, and what it shows. */
type Entry = { key: string; status: StopStatus; at: number; content: ReactNode; seed?: string };

/** The reach from this item down to the next: solid once the stop above is confirmed, dash-dot while it is being checked. */
function ReachLine({ kind }: { kind: Reach }) {
  return (
    <span className={styles.seg} data-kind={kind} aria-hidden="true">
      <svg>
        <line x1="12" x2="12" y1="0" y2="100%" />
      </svg>
    </span>
  );
}

/** The spring at the headwater: the map's rule of Vs, seeded from the receipt id. Drawn once, when the trace ends. */
function SpringMark({ seed }: { seed: string }) {
  const g = springGeometry(seed);
  return (
    // The circle's centre sits on the line's dot; the box is 64 px, centred on the line.
    // A clipping box, so on a phone the mark can be cropped to 48 px and kept off the screen edge.
    <span className={styles.spring} style={{ top: `${11 - g.cy}px` }} aria-hidden="true">
      <svg viewBox="0 0 64 64">
      {g.contours.map((d, i) => (
        <path key={i} className={styles.contour} data-index={i === g.contours.length - 1 || undefined} d={d} />
      ))}
      <path className={styles.springStream} d={g.stream} />
      <circle className={styles.springCircle} cx={SPRING_X} cy={g.cy} r={SPRING_R} pathLength={1} />
      </svg>
    </span>
  );
}

/** Stops oldest first, with a gap row between two stops that says how far apart in time they are. */
function withGaps(entries: Entry[]): RiverItem[] {
  const items: RiverItem[] = [];
  entries.forEach((e, i) => {
    const open = e.status === "checking" || e.status === "window";
    items.push({ key: e.key, kind: "stop", status: e.status, reach: open ? "open" : "solid", content: e.content, seed: e.seed });
    const lower = entries[i + 1];
    if (!lower || Number.isNaN(e.at) || Number.isNaN(lower.at)) return;
    const gap = formatGap(lower.at - e.at);
    if (!gap) return;
    items.push({
      key: `gap:${e.key}:${lower.key}`,
      kind: "gap",
      reach: open || lower.status === "checking" ? "open" : "solid",
      content: `${gap} upstream`,
    });
  });
  return items;
}

const REDUCE = "(prefers-reduced-motion: reduce)";

/**
 * FLIP over the line's items, transform only, with one read pass and one write pass per update. Items that move
 * slide first; a new item fades in after they land (so nothing slides over a stop), and its reach draws upward.
 */
function useFlip(ref: RefObject<HTMLOListElement | null>, signature: string) {
  const tops = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const kids = [...list.children] as HTMLElement[];
    const reduce = window.matchMedia(REDUCE).matches;

    // Read: where each item was (layout position plus any slide still running) and where it is now.
    const fresh: HTMLElement[] = [];
    const next = new Map<string, number>();
    const placed: { el: HTMLElement; top: number; height: number; from: number; running: number }[] = [];
    for (const el of kids) {
      const key = el.dataset.key ?? "";
      next.set(key, el.offsetTop);
      const was = tops.current.get(key);
      if (was === undefined) {
        fresh.push(el);
        continue;
      }
      const transform = getComputedStyle(el).transform;
      const running = transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
      placed.push({ el, top: el.offsetTop, height: el.offsetHeight, from: was + running, running });
    }

    // Slide only what cannot pass through words on screen. All slides share one duration and easing, so two items'
    // separation changes in step: if no two visible items overlap where the slides start, none overlap on the way
    // (they never overlap where they end). New items are hidden until the slides land. A stop that grew (a
    // confirmation adds its match line) would be crossed by the items below it; those jump instead.
    const sliding = new Set(placed.filter((p) => Math.abs(p.from - p.top) > 0.5));
    for (let changed = true; changed; ) {
      changed = false;
      const start = (p: (typeof placed)[number]) => (sliding.has(p) ? p.from : p.top);
      for (let i = 0; i < placed.length; i++)
        for (let j = i + 1; j < placed.length; j++) {
          const a = placed[i];
          const b = placed[j];
          if (!sliding.has(a) && !sliding.has(b)) continue;
          const overlap = Math.min(start(a) + a.height, start(b) + b.height) - Math.max(start(a), start(b));
          if (overlap <= 1) continue;
          sliding.delete(a);
          sliding.delete(b);
          changed = true;
        }
    }
    const moves: [HTMLElement, number][] = [];
    for (const p of placed) {
      if (sliding.has(p)) moves.push([p.el, p.from - p.top]);
      else if (p.running !== 0) {
        // Stop a slide still in flight: dropping the transition ends it at its place.
        p.el.style.transition = "none";
        p.el.style.transform = "";
      }
    }
    tops.current = next;

    // Write.
    if (reduce) {
      for (const el of fresh) {
        el.style.transition = "none";
        el.style.opacity = "0";
      }
      list.getBoundingClientRect();
      for (const el of fresh) {
        el.style.transition = "opacity 120ms linear";
        el.style.opacity = "";
      }
      return;
    }
    for (const [el, dy] of moves) {
      el.style.transition = "none";
      el.style.transform = `translateY(${dy}px)`;
    }
    for (const el of fresh) {
      el.style.transition = "none";
      el.style.opacity = "0";
      el.style.transform = "translateY(6px)";
      const reach = el.querySelector<SVGElement>(`.${styles.seg} svg`);
      if (reach) {
        reach.style.transition = "none";
        reach.style.transform = "translateY(100%)";
      }
    }
    list.getBoundingClientRect();
    const delay = moves.length > 0 ? 240 : 0;
    for (const [el] of moves) {
      el.style.transition = "transform var(--dur-settle) var(--ease-out)";
      el.style.transform = "";
    }
    for (const el of fresh) {
      el.style.transition = `opacity var(--dur-settle) var(--ease-out) ${delay}ms, transform var(--dur-settle) var(--ease-out) ${delay}ms`;
      el.style.opacity = "";
      el.style.transform = "";
      const reach = el.querySelector<SVGElement>(`.${styles.seg} svg`);
      if (reach) {
        reach.style.transition = `transform var(--dur-reach) var(--ease-pen) ${delay}ms`;
        reach.style.transform = "";
      }
    }
  }, [ref, signature]);
}

function River({ items, label }: { items: RiverItem[]; label: string }) {
  const ref = useRef<HTMLOListElement>(null);
  useFlip(ref, items.map((i) => `${i.key}:${i.status ?? ""}`).join("|"));
  return (
    <ol ref={ref} className={styles.river} aria-label={label} data-part="river">
      {items.map((item, i) => (
        <li key={item.key} data-key={item.key} className={item.kind === "gap" ? styles.gapRow : styles.stop} data-status={item.status}>
          {i < items.length - 1 ? <ReachLine kind={item.reach} /> : null}
          {item.kind === "stop" ? <span className={styles.dot} aria-hidden="true" /> : null}
          {item.status === "headwater" && item.seed ? <SpringMark seed={item.seed} /> : null}
          {item.content}
        </li>
      ))}
    </ol>
  );
}

function SetAside({ rows, ctx }: { rows: ListRow[]; ctx: Ctx }) {
  const narrow = useNarrow();
  if (rows.length === 0) return null;
  return (
    <div className={styles.aside}>
      <h3 className={styles.asideTitle}>Checked and set aside</h3>
      <ul>
        {rows.map((row) => {
          const said = row.said ? <Said text={row.said} mark={null} className={styles.asideSaid} /> : null;
          const meta = row.who || row.when ? <p className={styles.meta}>{[row.who, row.when].filter(Boolean).join(" · ")}</p> : null;
          const matchText = row.match?.text.replace(/^Not the same image\.\s*/, "");
          const provenance = <Provenance row={row} ctx={ctx} />;
          return (
            <li key={row.key} id={`row-${row.key}`}>
              <div className={styles.stopBody} data-has-image={row.mediaUrl ? true : undefined} data-size="stop">
                <Thumb src={imageSrc({ fixture: ctx.sample }, row.mediaUrl)} alt={`Image in ${row.who ? `${row.who}’s` : "this"} post, not the same image`} size="stop" />
                <div className={styles.stopText}>
                  <p className={styles.stopLabel}>{row.match && !row.match.confirmed ? "Not the same image" : row.title}</p>
                  {narrow ? (
                    // On a phone the verdict, picture, tag and raw link stay; the quote and who and when fold with the match figures.
                    <>
                      {provenance}
                      <StopNotes row={row} matchText={matchText} lead={<>{said}{meta}</>} />
                    </>
                  ) : (
                    <>
                      {said}
                      {meta}
                      {provenance}
                      <StopNotes row={row} matchText={matchText} />
                    </>
                  )}
                  {row.reason && row.state !== "result" ? <p className={styles.evidence}>{row.reason}</p> : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/* ---------- the answer beside the line ---------- */

/** "SN22 Desearch · GET /twitter · replayed": the last subnet call that came back. A sample run never shows an elapsed time. */
function stakeLine(line: LiveLine): string | null {
  const call = line.lastCall;
  if (!call) return null;
  const who = call.subnet.netuid !== null ? `SN${call.subnet.netuid} ${call.subnet.name}` : call.subnet.name;
  return `${who} · ${shortEndpoint(call.endpoint)} · ${line.sample ? "replayed" : "answered"}`;
}

/**
 * The answer beside the line, as one block both phases draw: kicker, number, lede, who and when, and two timing
 * lines. Every slot keeps its height when its words change (reserves in the CSS), so the page does not move when
 * the first copy is confirmed or when the headwater lands.
 */
function GaugeBlock({ kicker, number, lede, where, timing }: { kicker: ReactNode; number: string; lede: string; where: string | null; timing: [string, string] }) {
  return (
    <>
      <div aria-live="polite">
        <p className={styles.kicker}>{kicker}</p>
        <p className={styles.gap} data-part="number">
          {number}
        </p>
        <p className={styles.gapSub}>{lede}</p>
      </div>
      <p className={styles.where} data-reserve>
        {where}
      </p>
      <div className={styles.timing} data-part="timing">
        <p>{timing[0]}</p>
        <p>{timing[1]}</p>
      </div>
    </>
  );
}

/** "Posted by example_archive on X, 2 Feb 2026." The day only, so it fits one line on a phone; the stop below has the time. */
function postedBy(who: string | null, platform: string | null, at: string | null): string {
  const day = formatDay(at);
  return `Posted by ${who ?? "an account"}${platform ? ` on ${platform}` : ""}${day ? `, ${day}` : ""}.`;
}

/** While tracing: "Tracing", then the earliest copy confirmed so far. Only a confirmed copy changes the number. */
function Gauge({ line, stopped }: { line: LiveLine; stopped: string | null }) {
  const best = line.best;
  let number = "Tracing";
  let lede = "Looking for earlier copies of the post you traced.";
  if (best) {
    number = best.gap ?? "Earlier";
    lede = best.gap ? "before the post you traced." : "Posted before the one you traced.";
  }
  if (stopped) {
    number = "Stopped";
    lede = stopped;
  }
  return (
    <div className={styles.answer} data-live>
      <GaugeBlock
        kicker={
          best ? (
            <>
              Earliest copy found <span className={styles.soFar}>so far</span>
            </>
          ) : (
            "No copy confirmed yet"
          )
        }
        number={number}
        lede={lede}
        where={best ? postedBy(best.who, best.platform, new Date(best.at).toISOString()) : null}
        timing={[
          stakeLine(line) ?? (line.sample ? "Replaying sample subnet data" : "Calling the subnets"),
          line.total > 0 ? `${line.checked} of ${line.total} ${line.total === 1 ? "copy" : "copies"} checked against your picture` : "No copy to check yet",
        ]}
      />
    </div>
  );
}

/** The done timing line: on a sample, only the matcher's real time; live, the whole trace. */
function doneTiming(receipt: ReceiptData): string {
  if (!receipt.fixture) return `Finished in ${(receipt.timings.total_ms / 1000).toFixed(1)} s`;
  const verify = receipt.timings.steps.find((s) => s.step === "verify");
  return verify && verify.duration_ms > 0 ? `Image matching took ${(verify.duration_ms / 1000).toFixed(1)} s · subnet answers replayed` : "Subnet answers replayed";
}

function FoundAnswer({ h, receipt, drift, ctx }: { h: Extract<Headline, { found: true }>; receipt: ReceiptData; drift: ListRow; ctx: Ctx }) {
  const tn = thenAndNow(receipt);
  const c = receipt.searched.candidates;
  return (
    // On a phone the caption change moves below the line, so the gap and the earliest copy share the first screen.
    <div className={styles.answer} data-split>
      <div>
        <GaugeBlock
          kicker="Earliest copy found"
          number={h.gap ?? "Earlier"}
          lede={h.gap ? "before the post you traced." : "Posted before the one you traced."}
          where={postedBy(h.who, h.platform, receipt.headwater.posted_at)}
          timing={[doneTiming(receipt), `${c.compared} ${c.compared === 1 ? "copy" : "copies"} checked, ${c.verified} the same image`]}
        />
      </div>
      <div className={styles.drift}>
        <h3 className={styles.driftTitle}>How the caption changed</h3>
        <p>{drift.said ?? drift.reason ?? "Not compared."}</p>
        {tn.quoted ? <p className={styles.evidence}>The underlined words are quoted from each caption, and were found there word for word.</p> : null}
        <Provenance row={drift} ctx={ctx} />
      </div>
    </div>
  );
}

function NegativeAnswer({ h, receipt, searches }: { h: Extract<Headline, { found: false }>; receipt: ReceiptData; searches: SearchLine[] }) {
  const windows = windowLines(receipt, searches);
  const from = windows[0]?.from;
  const to = windows.at(-1)?.to;
  const withHits = searches.filter((s) => /^[1-9]/.test(s.outcome)).length;
  return (
    <div className={styles.answer}>
      <div aria-live="polite">
        <p className={styles.negative}>No earlier copy found.</p>
        <p className={styles.gapSub}>
          {from && to ? (
            <>
              In the searched window, <span className={styles.nowrap}>{from}</span> to <span className={styles.nowrap}>{to}</span>.
            </>
          ) : (
            "In the searched window."
          )}
        </p>
      </div>
      <p className={styles.where}>
        {searches.length} search{searches.length === 1 ? "" : "es"} on X, Reddit and the web; {withHits === 0 ? "none returned a post" : `${withHits} returned a result, and none was an earlier copy`}.
      </p>
      {h.reason ? <p className={styles.where}>{h.reason}</p> : null}
      <p className={styles.evidence}>
        This does not prove the image is new. It means nothing earlier turned up in what these subnets index, over these dates.
      </p>
    </div>
  );
}

/** "The post you traced", or "The image you traced" when it was an image with no post behind it. */
const tracedLabel = (receipt: Pick<ReceiptData, "input" | "viral_post">) => (tracesPost(receipt) ? "The post you traced" : "The image you traced");

/** Opens the search list if it is closed, then goes to the window's first call in it. */
function openSearchList(e: React.MouseEvent<HTMLAnchorElement>) {
  const target = document.getElementById(e.currentTarget.hash.slice(1));
  if (!target) return;
  e.preventDefault();
  for (let el = target.closest("details"); el; el = el.parentElement?.closest("details") ?? null) el.open = true;
  target.scrollIntoView({ block: "center" });
  history.replaceState(null, "", e.currentTarget.hash);
}

/** The searched windows on the line, oldest first, then the web searches, which have no window. */
function windowEntries(receipt: ReceiptData, searches: SearchLine[]): Entry[] {
  const entries: Entry[] = windowLines(receipt, searches).map((w) => ({
    key: `window:${w.label}`,
    status: "window",
    at: Number.NaN,
    content: (
      <>
        <p className={styles.windowDates}>{w.from === w.to ? w.from : `${w.from} to ${w.to}`}</p>
        <p className={styles.meta}>
          <a className={styles.viaLink} href={`#${searchAnchor(w.label)}`} onClick={openSearchList}>
            {w.searches} search{w.searches === 1 ? "" : "es"}
          </a>
          , {w.results === 0 ? "nothing returned" : `${w.results} post${w.results === 1 ? "" : "s"} returned, none the same image`}
          {w.failed > 0 ? `, ${w.failed} failed` : ""}
        </p>
        {w.via ? <p className={styles.via}>{w.via}</p> : null}
      </>
    ),
  }));
  const web = searches.filter((s) => s.platform === "Web");
  if (web.length > 0) {
    const results = web.reduce((n, s) => n + (Number.parseInt(s.outcome, 10) || 0), 0);
    const subnets = [...new Set(web.map((s) => /^SN\d+/.exec(s.source)?.[0] ?? s.source))].join(", ");
    const anchor = web.find((s) => s.start === null) ? searchAnchor("any date") : null;
    entries.push({
      key: "window:web",
      status: "window",
      at: Number.NaN,
      content: (
        <p className={styles.meta}>
          and{" "}
          {anchor ? (
            <a className={styles.viaLink} href={`#${anchor}`} onClick={openSearchList}>
              {web.length} web search{web.length === 1 ? "" : "es"}
            </a>
          ) : (
            `${web.length} web search${web.length === 1 ? "" : "es"}`
          )}{" "}
          · {subnets}, {results === 0 ? "nothing returned" : `${results} result${results === 1 ? "" : "s"}, none an earlier copy`}
        </p>
      ),
    });
  }
  return entries;
}

/* ---------- below the line, on done ---------- */

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={styles.section}>
      <h3 className={styles.sectionTitle}>{title}</h3>
      <div className={styles.sectionBody}>{children}</div>
    </section>
  );
}

const quoted = (text: string) => `“${text}”`;

function SearchList({ searches, receipt, raws }: { searches: SearchLine[]; receipt: ReceiptData; raws: Raws }) {
  if (searches.length === 0) return null;
  const withHits = searches.filter((s) => /^[1-9]/.test(s.outcome)).length;
  const total = `${searches.length} search${searches.length === 1 ? "" : "es"}`;
  const summary = withHits === 0 ? `${total}, none returned a result` : `${total}, ${withHits} returned a result`;
  const groups = groupSearches(searches, receipt.searched.windows);
  const anchored = new Set<string>();
  return (
    <details className={styles.searches} open={receipt.headwater.state !== "result"}>
      <summary>
        {summary}.<span className={styles.whenClosed}> Show each one.</span>
        <span className={styles.whenOpen}> Hide.</span>
      </summary>
      <ol className={styles.searchList}>
        {groups.map((g) => (
          <li key={`${g.platform}|${g.source}|${g.query}|${g.after}`}>
            <p>
              {quoted(g.query)}
              <span className={styles.tags}>
                {" "}
                {g.platform} · {g.source}
                {g.after ? " · after the post, for who carried it" : ""}
              </span>
            </p>
            <ul className={styles.windows}>
              {g.windows.map((w) => {
                const call = receipt.calls.find((c) => c.call_id === w.callId);
                return (
                  <li key={w.callId} id={anchored.has(w.label) ? undefined : (anchored.add(w.label), searchAnchor(w.label))}>
                    {call?.raw_response_url ? (
                      <RawLink url={call.raw_response_url} doc={raws[w.callId]} label={`Open raw response: ${g.query}, ${w.label}, ${w.endpoint}`}>
                        {w.label}
                      </RawLink>
                    ) : (
                      w.label
                    )}{" "}
                    <span className={styles.outcome}>{w.outcome}</span>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ol>
    </details>
  );
}

/** "Queries sent: a; b (no answer)", where no answer means every request for that query failed. */
function queriesSentText(receipt: ReceiptData, searches: SearchLine[]): string {
  const sent = receipt.searched.queries_sent.map((q) => {
    const calls = searches.filter((s) => s.query === q);
    return calls.length > 0 && calls.every((s) => s.outcome.startsWith("failed")) ? `${q} (no answer)` : q;
  });
  return sent.length > 0 ? ` Queries sent: ${sent.join("; ")}.` : "";
}

function Footer({ receipt, searches, raws }: { receipt: ReceiptData; searches: SearchLine[]; raws: Raws }) {
  const narrow = useNarrow();
  const s = receipt.searched;
  const c = s.candidates;
  const timing = timingLine(receipt);
  const sources = [
    ...new Set(
      s.sources
        .filter((x) => x.calls > 0)
        .map((x) => `${x.platform === "web" ? "the web" : x.platform === "x" ? "X" : "Reddit"} via ${x.subnet === "desearch" ? "Desearch (SN22)" : "Data Universe (SN13)"}`),
    ),
  ];
  const searched = (
    <div>
      <dt>Searched</dt>
      <dd>
        {sources.length > 0 ? `${sources.join(", ")}. ` : ""}
        {receipt.viral_post.posted_at ? "Windows back from the post" : "Windows back from when you traced it"}: {s.windows.map((w) => w.label).join(", ") || "none"}.
        {queriesSentText(receipt, searches)}
        <SearchList searches={searches} receipt={receipt} raws={raws} />
      </dd>
    </div>
  );
  const notCovered = (
    <div>
      <dt>Not covered</dt>
      <dd>{s.not_covered.join(", ")}.</dd>
    </div>
  );
  const candidates = (
    <div>
      <dt>Candidates</dt>
      <dd>
        {c.found} found, {c.earlier_than_viral} earlier than {tracesPost(receipt) ? "the post" : "the image"}, {c.compared} compared, {c.verified} confirmed as the same image
        {c.not_compared > 0 ? `, ${c.not_compared} not compared` : ""}.
      </dd>
    </div>
  );
  const notes =
    receipt.notes.length > 0 ? (
      <div>
        <dt>Notes</dt>
        <dd>
          {receipt.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </dd>
      </div>
    ) : null;
  const receiptRow = (
    <div>
      <dt>Receipt</dt>
      <dd>
        <span className={styles.mono}>{receipt.receipt_id}</span>, {formatWhen(receipt.created_at)}.{timing ? ` ${timing}` : ""}
      </dd>
    </div>
  );
  return (
    <footer className={styles.footer}>
      {narrow ? (
        <>
          <dl className={styles.facts}>
            {searched}
            {notCovered}
          </dl>
          <details className={styles.fold}>
            <summary>Counts, notes and receipt id</summary>
            <dl className={styles.facts}>
              {candidates}
              {notes}
              {receiptRow}
            </dl>
          </details>
        </>
      ) : (
        <dl className={styles.facts}>
          {searched}
          {candidates}
          {notCovered}
          {notes}
          {receiptRow}
        </dl>
      )}
      <p className={styles.verdict}>A receipt says where a post came from, not whether it is true. Image matches are confirmed by local code, not by a model.</p>
    </footer>
  );
}

function Below({ receipt, model, rows, ctx }: { receipt: ReceiptData; model: ReturnType<typeof buildModel>; rows: ReturnType<typeof upstream>; ctx: Ctx }) {
  const amps = rows.amplifiers;
  return (
    <>
      <div className={styles.sections}>
        {!model.headline.found ? (
          <Section title="How the caption changed">
            <p>{rows.drift.said ?? rows.drift.reason}</p>
            <Provenance row={rows.drift} ctx={ctx} />
          </Section>
        ) : null}
        <Section title="Who carried it further">
          <p>{amps.said ?? amps.reason}</p>
          {amps.details.length > 0 ? (
            <Fold summary={`${amps.details.length} account${amps.details.length === 1 ? "" : "s"}`}>
              <ul className={styles.accounts}>
                {amps.details.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </Fold>
          ) : null}
          <Provenance row={amps} ctx={ctx} />
        </Section>
        <Section title="What the image shows">
          {rows.describe.said ? <p className={styles.asideSaid}>{quoted(rows.describe.said)}</p> : <p>{rows.describe.reason}</p>}
          {rows.describe.details.length > 0 ? (
            <Fold summary="Text and queries">
              {rows.describe.details.map((line) => (
                <p key={line} className={styles.meta}>
                  {line}
                </p>
              ))}
            </Fold>
          ) : null}
          <Provenance row={rows.describe} ctx={ctx} />
        </Section>
      </div>
      <Footer receipt={receipt} searches={model.searches} raws={ctx.raws} />
    </>
  );
}

/* ---------- the receipt, live and finished ---------- */

/**
 * The sample notice. The same words from the first frame to the finished receipt: the lead depends only on how the
 * fixtures were made, which the stream says first. The disclosure stays closed, so its fuller text on done changes nothing.
 */
function Banner({ kinds, receipt }: { kinds: readonly string[]; receipt: ReceiptData | undefined }) {
  return (
    <div className={styles.banner} role="note" data-part="banner">
      <p>
        <strong>Sample subnet data.</strong> {sampleBannerLead(kinds)}
      </p>
      <details className={styles.bannerMore}>
        <summary>What is sample</summary>
        <p>{receipt ? sampleBannerText(receipt) : sampleBannerStart(kinds)}</p>
      </details>
    </div>
  );
}

/**
 * One tree for the whole trace, so the line's items keep their DOM nodes from the first checking stop to the
 * finished receipt: stops slide and fill in place, and the top one becomes the headwater.
 */
function Trace({ view, line, uploadUrl, stopped }: { view: ReceiptView; line: LiveLine; uploadUrl: string | null; stopped: string | null }) {
  const receipt = view.outcome.kind === "done" ? view.receipt : undefined;

  if (!receipt) {
    const ctx: Ctx = { calls: line.calls, windows: line.windows, raws: view.raws, sample: line.sample };
    const entries: Entry[] = line.stops.map((s) => {
      const checking = s.status === "checking";
      return {
        key: s.key,
        status: s.status,
        at: s.at,
        content: (
          <Stop
            row={s.row}
            ctx={ctx}
            kicker={checking ? `Checking this ${s.row.platform ? `${s.row.platform} ` : ""}copy against your picture` : undefined}
            image={imageSrc({ fixture: line.sample }, s.row.mediaUrl)}
            alt={altFor(s.row)}
          />
        ),
      };
    });
    if (line.traced) {
      const label = line.tracedIsPost ? "The post you traced" : "The image you traced";
      const image = imageSrc({ fixture: line.sample }, line.traced.mediaUrl) ?? (uploadUrl && /^blob:/.test(uploadUrl) ? uploadUrl : null);
      entries.push({
        key: "viral_post",
        status: "traced",
        at: line.tracedAt ?? Number.NaN,
        content: <Stop row={line.traced} ctx={ctx} kicker={label} image={image} alt={altFor(line.traced, label)} />,
      });
    }
    return (
      <>
        {line.sample ? <Banner kinds={line.fixtureKinds} receipt={undefined} /> : null}
        <div className={styles.hero}>
          <Gauge line={line} stopped={stopped} />
          <div className={styles.lineCol}>
            <River items={withGaps(entries)} label="Copies found so far, oldest first, down to the post you traced" />
            <SetAside rows={line.setAside} ctx={ctx} />
          </div>
        </div>
      </>
    );
  }

  const model = buildModel(receipt, view.raws);
  const rows = upstream(receipt, model.list);
  const h = model.headline;
  const ctx: Ctx = { calls: receipt.calls, windows: receipt.searched.windows, raws: view.raws, sample: receipt.fixture };
  const at = (key: string) => Date.parse(receipt.copies.find((c) => c.copy_id === key)?.posted_at ?? "");
  const tn = thenAndNow(receipt);
  const marks = tn.quoted ? tn : { then: null, now: null };
  const label = tracedLabel(receipt);
  const tracedImage = tracedImageSrc(receipt, uploadUrl);

  let entries: Entry[];
  if (h.found) {
    entries = [
      ...(rows.headwater
        ? [
            {
              key: rows.headwater.key,
              status: "headwater" as const,
              at: at(rows.headwater.key),
              seed: receipt.receipt_id,
              content: (
                <Stop
                  row={rows.headwater}
                  ctx={ctx}
                  kicker="Earliest confirmed copy"
                  image={imageSrc(receipt, rows.headwater.mediaUrl)}
                  alt={altFor(rows.headwater, "Earliest confirmed copy")}
                  mark={marks.then}
                  size="lead"
                />
              ),
            },
          ]
        : []),
      ...rows.between.map((row) => ({
        key: row.key,
        status: "confirmed" as const,
        at: at(row.key),
        content: <Stop row={row} ctx={ctx} image={imageSrc(receipt, row.mediaUrl)} alt={altFor(row)} />,
      })),
      {
        key: "viral_post",
        status: "traced",
        at: Date.parse(receipt.viral_post.posted_at ?? ""),
        content: <Stop row={rows.traced} ctx={ctx} kicker={label} image={tracedImage} alt={altFor(rows.traced, label)} mark={marks.now} />,
      },
    ];
  } else {
    entries = [
      ...windowEntries(receipt, model.searches),
      {
        key: "viral_post",
        status: "traced",
        at: Number.NaN,
        content: <Stop row={rows.traced} ctx={ctx} kicker={label} image={tracedImage} alt={altFor(rows.traced, label)} size="lead" />,
      },
    ];
  }

  return (
    <>
      {receipt.fixture ? <Banner kinds={line.fixtureKinds.length > 0 ? line.fixtureKinds : receipt.fixture_kinds} receipt={receipt} /> : null}
      <div className={styles.hero}>
        {h.found ? <FoundAnswer h={h} receipt={receipt} drift={rows.drift} ctx={ctx} /> : <NegativeAnswer h={h} receipt={receipt} searches={model.searches} />}
        <div className={styles.lineCol}>
          <River
            items={withGaps(entries)}
            label={h.found ? `Earlier copies, oldest first, down to ${label.toLowerCase()}` : `Searched windows, oldest first, down to ${label.toLowerCase()}`}
          />
          <SetAside rows={rows.setAside} ctx={ctx} />
        </div>
      </div>
      <Below receipt={receipt} model={model} rows={rows} ctx={ctx} />
    </>
  );
}

function Coverage() {
  return (
    <p className={styles.coverage}>
      Desearch (SN22) searches X and the web. Data Universe (SN13) searches X and Reddit. Chutes (SN64) reads the image and the captions. Not covered: Facebook,
      Instagram, TikTok and Telegram. A receipt says where a post came from, not whether it is true.
    </p>
  );
}

export function Receipt({ state, uploadUrl = null }: { state: TraceState; uploadUrl?: string | null }) {
  const events = state.status === "running" || state.status === "finished" ? state.events : [];
  const view: ReceiptView = foldEvents(events);
  const line = foldLine(events);
  const { outcome } = view;
  const phase = state.status === "idle" || state.status === "rejected" ? "idle" : outcome.kind;
  const receipt = view.receipt;
  const headingRef = useRef<HTMLHeadingElement>(null);

  // When a trace ends, land the reader on the answer once: on a phone, scroll the receipt to the top; everywhere,
  // move focus to it, so a keyboard user whose example button was disabled mid-trace is not left on the page body.
  const ended = phase === "done" || phase === "error" || phase === "unavailable";
  useEffect(() => {
    if (!ended) return;
    if (window.matchMedia(NARROW).matches) {
      const reduce = window.matchMedia(REDUCE).matches;
      document.getElementById("receipt")?.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
    }
    headingRef.current?.focus({ preventScroll: true });
  }, [ended]);

  // Cause and effect, on Android: a tick per confirmed copy, and a longer one when the headwater lands.
  const confirmed = line.stops.filter((s) => s.status === "confirmed").length;
  useEffect(() => {
    if (confirmed > 0) haptic("confirm");
  }, [confirmed]);
  const landed = phase === "done" && receipt?.headwater.state === "result";
  useEffect(() => {
    if (landed) haptic("headwater");
  }, [landed]);

  const showLine = (phase === "running" || phase === "error" || (phase === "done" && receipt)) && line.receiptId !== null;
  return (
    <section id="receipt" className={styles.receipt} data-phase={phase} aria-labelledby="receipt-heading">
      <h2 id="receipt-heading" ref={headingRef} tabIndex={-1} className="visually-hidden">
        Receipt
      </h2>
      <div className={styles.stack}>
        {showLine ? <Trace view={view} line={line} uploadUrl={uploadUrl} stopped={outcome.kind === "error" ? outcome.message : null} /> : null}
        {outcome.kind === "unavailable" ? (
          <div className={styles.status}>
            <p className={styles.statusLead}>Nothing was traced.</p>
            <p>{outcome.reason} No subnet was called and no receipt was made.</p>
          </div>
        ) : null}
        {outcome.kind === "error" && !showLine ? (
          <div className={styles.status}>
            <p className={styles.statusLead}>The trace stopped.</p>
            <p>{outcome.message}</p>
          </div>
        ) : null}
        {outcome.kind === "done" && !receipt ? <p className={styles.statusLead}>The trace finished without a receipt.</p> : null}
      </div>
      {phase === "idle" || phase === "unavailable" ? <Coverage /> : null}
    </section>
  );
}
