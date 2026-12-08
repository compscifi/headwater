"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { Receipt as ReceiptData } from "@headwater/core";

import {
  buildModel,
  callLabels,
  foldSummary,
  formatWhen,
  groupSearches,
  imageSrc,
  sampleBannerLead,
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
import { foldEvents, type ReceiptView, type RowView } from "@/lib/receipt-view";

import styles from "./receipt.module.css";
import type { TraceState } from "./use-trace";

const RAW_ROUTE = "/api/raw/";

type Raws = Record<string, unknown>;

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
function Provenance({ row, receipt, raws }: { row: ListRow; receipt: ReceiptData; raws: Raws }) {
  const calls = row.callIds.map((id) => receipt.calls.find((c) => c.call_id === id)).filter((c) => c?.raw_response_url);
  const sample = calls.some((c) => c?.mode === "fixture");
  const words = [row.platform, row.source, sample ? "sample" : null].filter(Boolean);
  if (words.length === 0 && calls.length === 0) return null;
  const rowNetuid = calls[0]?.netuid ?? null;
  const labels = callLabels(calls.filter((c) => c !== undefined), receipt.searched.windows);
  return (
    <p className={styles.provenance}>
      {words.length > 0 ? <span className={styles.tags}>{words.join(" · ")}</span> : null}
      {calls.map((call, i) => {
        if (!call) return null;
        const full = labels.get(call.call_id) ?? call.endpoint;
        const short = shortEndpoint(full);
        return (
          <RawLink
            key={call.call_id}
            url={call.raw_response_url!}
            doc={raws[call.call_id]}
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

const quoted = (text: string) => `“${text}”`;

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

/** A caption in quotes, with the words the drift check found word for word underlined. */
function Said({ text, mark, className }: { text: string; mark: string | null; className: string }) {
  const parts = splitMark(text, mark);
  return (
    <p className={className}>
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
  receipt,
  raws,
  label,
  image,
  mark = null,
  size = "stop",
}: {
  row: ListRow;
  receipt: ReceiptData;
  raws: Raws;
  label?: string;
  image: string | null;
  mark?: string | null;
  size?: "lead" | "stop";
}) {
  let alt = "Image in this post";
  if (label) alt = `Image in the ${label.toLowerCase()}`;
  else if (row.who) alt = `Image in ${row.who}’s post`;
  return (
    <div className={styles.stopBody} data-has-image={image ? true : undefined} data-size={size}>
      <Thumb src={image} alt={alt} size={size} />
      <div className={styles.stopText}>
        {label ? <p className={styles.stopLabel}>{label}</p> : null}
        {row.said ? <Said text={row.said} mark={mark} className={styles.said} /> : null}
        {row.who || row.when ? <p className={styles.meta}>{[row.who, row.when].filter(Boolean).join(" · ")}</p> : null}
        {!row.said && row.reason ? <p className={styles.meta}>{row.reason}</p> : null}
        <Provenance row={row} receipt={receipt} raws={raws} />
        <StopNotes row={row} />
      </div>
    </div>
  );
}

function FoundAnswer({ h, receipt, drift, raws }: { h: Extract<Headline, { found: true }>; receipt: ReceiptData; drift: ListRow; raws: Raws }) {
  const tn = thenAndNow(receipt);
  return (
    // On a phone the caption change moves below the line, so the gap and the earliest copy share the first screen.
    <div className={styles.answer} data-split>
      <div>
        <p className={styles.kicker}>Earliest copy found</p>
        {h.gap ? (
          <>
            <p className={styles.gap}>{h.gap}</p>
            <p className={styles.gapSub}>before the post you traced.</p>
          </>
        ) : (
          <p className={styles.gapSub}>Posted before the one you traced.</p>
        )}
        <p className={styles.where}>
          {h.who ? `Posted by ${h.who}` : "Posted"}
          {h.platform ? ` on ${h.platform}` : ""}
          {h.when ? `, ${h.when}` : ""}.
        </p>
      </div>
      <div className={styles.drift}>
        <h3 className={styles.driftTitle}>How the caption changed</h3>
        <p>{drift.said ?? drift.reason ?? "Not compared."}</p>
        {tn.quoted ? <p className={styles.evidence}>The underlined words are quoted from each caption, and were found there word for word.</p> : null}
        <Provenance row={drift} receipt={receipt} raws={raws} />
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
      <p className={styles.kicker} data-quiet>
        Earliest copy
      </p>
      <p className={styles.negative}>No earlier copy found.</p>
      <p className={styles.gapSub}>{from && to ? (
          <>
            In the searched window, <span className={styles.nowrap}>{from}</span> to <span className={styles.nowrap}>{to}</span>.
          </>
        ) : (
          "In the searched window."
        )}</p>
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
const tracedLabel = (receipt: ReceiptData) => (tracesPost(receipt) ? "The post you traced" : "The image you traced");

function FoundLine({ rows, receipt, raws, uploadUrl }: { rows: ReturnType<typeof upstream>; receipt: ReceiptData; raws: Raws; uploadUrl: string | null }) {
  const tn = thenAndNow(receipt);
  const marks = tn.quoted ? tn : { then: null, now: null };
  return (
    <div className={styles.lineCol}>
      {rows.headwater ? (
        <div className={styles.source} id={`row-${rows.headwater.key}`}>
          <Stop row={rows.headwater} receipt={receipt} raws={raws} label="Earliest confirmed copy" image={imageSrc(receipt, rows.headwater.mediaUrl)} mark={marks.then} size="lead" />
        </div>
      ) : null}
      <ol className={styles.line} aria-label={`Later copies, oldest first, down to ${tracedLabel(receipt).toLowerCase()}`}>
        {rows.between.map((row) => (
          <li key={row.key} id={`row-${row.key}`} className={styles.stop}>
            <Stop row={row} receipt={receipt} raws={raws} image={imageSrc(receipt, row.mediaUrl)} />
          </li>
        ))}
        <li id="row-viral_post" className={styles.stop} data-traced>
          <Stop row={rows.traced} receipt={receipt} raws={raws} label={tracedLabel(receipt)} image={tracedImageSrc(receipt, uploadUrl)} mark={marks.now} />
        </li>
      </ol>
      <SetAside rows={rows.setAside} receipt={receipt} raws={raws} />
    </div>
  );
}

function SetAside({ rows, receipt, raws }: { rows: ListRow[]; receipt: ReceiptData; raws: Raws }) {
  const narrow = useNarrow();
  if (rows.length === 0) return null;
  return (
    <div className={styles.aside}>
      <h3 className={styles.asideTitle}>Checked and set aside</h3>
      <ul>
        {rows.map((row) => {
          const said = row.said ? <p className={styles.asideSaid}>{quoted(row.said)}</p> : null;
          const meta = row.who || row.when ? <p className={styles.meta}>{[row.who, row.when].filter(Boolean).join(" · ")}</p> : null;
          const matchText = row.match?.text.replace(/^Not the same image\.\s*/, "");
          const provenance = <Provenance row={row} receipt={receipt} raws={raws} />;
          return (
            <li key={row.key} id={`row-${row.key}`}>
              <div className={styles.stopBody} data-has-image={row.mediaUrl ? true : undefined} data-size="stop">
                <Thumb src={imageSrc(receipt, row.mediaUrl)} alt={`Image in ${row.who ? `${row.who}’s` : "this"} post, not the same image`} size="stop" />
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

/** Opens the search list if it is closed, then goes to the window's first call in it. */
function openSearchList(e: React.MouseEvent<HTMLAnchorElement>) {
  const target = document.getElementById(e.currentTarget.hash.slice(1));
  if (!target) return;
  e.preventDefault();
  for (let el = target.closest("details"); el; el = el.parentElement?.closest("details") ?? null) el.open = true;
  target.scrollIntoView({ block: "center" });
  history.replaceState(null, "", e.currentTarget.hash);
}

function NegativeLine({ traced, receipt, searches, raws, uploadUrl }: { traced: ListRow; receipt: ReceiptData; searches: SearchLine[]; raws: Raws; uploadUrl: string | null }) {
  const windows = windowLines(receipt, searches);
  return (
    <div className={styles.lineCol}>
      <ol className={styles.line} data-empty aria-label="Searched windows, oldest first, down to the post you traced">
        {windows.map((w) => (
          <li key={w.label} className={styles.stop} data-window>
            <p className={styles.windowDates}>
              {w.from === w.to ? w.from : `${w.from} to ${w.to}`}
            </p>
            <p className={styles.meta}>
              <a className={styles.viaLink} href={`#${searchAnchor(w.label)}`} onClick={openSearchList}>
                {w.searches} search{w.searches === 1 ? "" : "es"}
              </a>
              , {w.results === 0 ? "nothing returned" : `${w.results} post${w.results === 1 ? "" : "s"} returned, none the same image`}
              {w.failed > 0 ? `, ${w.failed} failed` : ""}
            </p>
            {w.via ? <p className={styles.via}>{w.via}</p> : null}
          </li>
        ))}
        <li id="row-viral_post" className={styles.stop} data-traced>
          <Stop row={traced} receipt={receipt} raws={raws} label={tracedLabel(receipt)} image={tracedImageSrc(receipt, uploadUrl)} size="lead" />
        </li>
      </ol>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={styles.section}>
      <h3 className={styles.sectionTitle}>{title}</h3>
      <div className={styles.sectionBody}>{children}</div>
    </section>
  );
}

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

function FinishedReceipt({ receipt, raws, uploadUrl }: { receipt: ReceiptData; raws: Raws; uploadUrl: string | null }) {
  const model = buildModel(receipt, raws);
  const rows = upstream(receipt, model.list);
  const h = model.headline;
  const lead = sampleBannerLead(receipt);
  const banner = sampleBannerText(receipt);
  const amps = rows.amplifiers;
  return (
    <>
      {lead ? (
        <div className={styles.banner} role="note">
          <p>
            <strong>Sample subnet data.</strong> {lead}
          </p>
          <details className={styles.bannerMore}>
            <summary>What is sample</summary>
            <p>{banner}</p>
          </details>
        </div>
      ) : null}
      <div className={styles.hero}>
        {h.found ? <FoundAnswer h={h} receipt={receipt} drift={rows.drift} raws={raws} /> : <NegativeAnswer h={h} receipt={receipt} searches={model.searches} />}
        {h.found ? (
          <FoundLine rows={rows} receipt={receipt} raws={raws} uploadUrl={uploadUrl} />
        ) : (
          <NegativeLine traced={rows.traced} receipt={receipt} searches={model.searches} raws={raws} uploadUrl={uploadUrl} />
        )}
      </div>
      <div className={styles.sections}>
        {!h.found ? (
          <Section title="How the caption changed">
            <p>{rows.drift.said ?? rows.drift.reason}</p>
            <Provenance row={rows.drift} receipt={receipt} raws={raws} />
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
          <Provenance row={amps} receipt={receipt} raws={raws} />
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
          <Provenance row={rows.describe} receipt={receipt} raws={raws} />
        </Section>
      </div>
      <Footer receipt={receipt} searches={model.searches} raws={raws} />
    </>
  );
}

function Progress({ rows, sample }: { rows: RowView[]; sample: boolean }) {
  return (
    <ol className={styles.progress}>
      {rows.map((row) => (
        <li key={row.rowId}>
          <p className={styles.progressLabel}>
            {row.label}
            <span className={styles.tags}>
              {" "}
              {sample ? "sample data" : row.subnet ? `${row.subnet.netuid !== null ? `SN${row.subnet.netuid} ` : ""}${row.subnet.name}` : ""}
            </span>
          </p>
          <p className={styles.meta}>{row.summary ?? "Waiting…"}</p>
        </li>
      ))}
    </ol>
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
  const { outcome } = view;
  const phase = state.status === "idle" || state.status === "rejected" ? "idle" : outcome.kind;
  const receipt = view.receipt;
  const headingRef = useRef<HTMLHeadingElement>(null);

  // When a trace ends, land the reader on the answer once: scroll the receipt to the top and move focus to it,
  // so a keyboard user whose example button was disabled mid-trace is not left on the page body.
  const ended = phase === "done" || phase === "error" || phase === "unavailable";
  useEffect(() => {
    if (!ended) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById("receipt")?.scrollIntoView({
      block: "start",
      behavior: reduce ? "auto" : "smooth",
    });
    headingRef.current?.focus({ preventScroll: true });
  }, [ended]);

  return (
    <section id="receipt" className={styles.receipt} data-phase={phase} aria-labelledby="receipt-heading">
      <h2 id="receipt-heading" ref={headingRef} tabIndex={-1} className="visually-hidden">
        Receipt
      </h2>
      <div aria-live="polite" className={styles.stack}>
        {phase === "running" ? (
          <div className={styles.status}>
            <p className={styles.statusLead}>{view.source === "sample" ? "Replaying sample subnet data…" : "Tracing upstream…"}</p>
            {view.rows.length > 0 ? <Progress rows={view.rows} sample={view.source === "sample"} /> : null}
          </div>
        ) : null}
        {outcome.kind === "unavailable" ? (
          <div className={styles.status}>
            <p className={styles.statusLead}>Nothing was traced.</p>
            <p>{outcome.reason} No subnet was called and no receipt was made.</p>
          </div>
        ) : null}
        {outcome.kind === "error" ? (
          <div className={styles.status}>
            <p className={styles.statusLead}>The trace stopped.</p>
            <p>{outcome.message}</p>
          </div>
        ) : null}
        {outcome.kind === "done" && receipt ? <FinishedReceipt receipt={receipt} raws={view.raws} uploadUrl={uploadUrl} /> : null}
        {outcome.kind === "done" && !receipt ? <p className={styles.statusLead}>The trace finished without a receipt.</p> : null}
      </div>
      {phase === "idle" || phase === "unavailable" ? <Coverage /> : null}
    </section>
  );
}
