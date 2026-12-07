"use client";

import type { Receipt as ReceiptData } from "@headwater/core";

import {
  buildModel,
  formatWhen,
  groupSearches,
  sampleBannerText,
  thenAndNow,
  timingLine,
  upstream,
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

/** "GET /twitter", "POST OnDemandData": the method and the last part of the path, short enough for a tag. */
function shortEndpoint(endpoint: string): string {
  if (endpoint.startsWith("local:")) return "local record";
  const [method, path = ""] = endpoint.split(" ");
  const last = path.split("/").filter(Boolean).pop() ?? path;
  return path.split("/").filter(Boolean).length <= 1 ? endpoint : `${method} ${last}`;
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
  return (
    <p className={styles.provenance}>
      {words.length > 0 ? <span className={styles.tags}>{words.join(" · ")}</span> : null}
      {calls.map((call, i) =>
        call ? (
          <RawLink
            key={call.call_id}
            url={call.raw_response_url!}
            doc={raws[call.call_id]}
            label={`Open raw response${calls.length > 1 ? ` ${i + 1} of ${calls.length}` : ""}: ${call.endpoint}${call.netuid !== null ? `, SN${call.netuid}` : ""}`}
          >
            <span title={call.endpoint}>
              {call.netuid !== null && call.netuid !== rowNetuid ? `SN${call.netuid} ` : ""}
              {shortEndpoint(call.endpoint)}
            </span>
            <span aria-hidden="true" className={styles.arrow}>
              ↗
            </span>
          </RawLink>
        ) : null,
      )}
    </p>
  );
}

const quoted = (text: string) => `“${text}”`;

/** One stop on the line: what the post said, who and when, how the image was matched, and its raw calls. */
function Stop({ row, receipt, raws, label }: { row: ListRow; receipt: ReceiptData; raws: Raws; label?: string }) {
  return (
    <>
      {label ? <p className={styles.stopLabel}>{label}</p> : null}
      {row.said ? <p className={styles.said}>{quoted(row.said)}</p> : null}
      {row.who || row.when ? <p className={styles.meta}>{[row.who, row.when].filter(Boolean).join(" · ")}</p> : null}
      {!row.said && row.reason ? <p className={styles.meta}>{row.reason}</p> : null}
      <Provenance row={row} receipt={receipt} raws={raws} />
      {row.match ? <p className={styles.evidence}>{row.match.text}</p> : null}
      {row.imageNote ? <p className={styles.evidence}>Image: {row.imageNote}</p> : null}
    </>
  );
}

function FoundAnswer({ h, receipt, drift, raws }: { h: Extract<Headline, { found: true }>; receipt: ReceiptData; drift: ListRow; raws: Raws }) {
  const tn = thenAndNow(receipt);
  return (
    <div className={styles.answer}>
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
      {tn.then || tn.now ? (
        <dl className={styles.thenNow}>
          {tn.then ? (
            <div>
              <dt>It said then</dt>
              <dd>{quoted(tn.then)}</dd>
            </div>
          ) : null}
          {tn.now ? (
            <div>
              <dt>The post you traced says</dt>
              <dd>{quoted(tn.now)}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      <div className={styles.drift}>
        <h3 className={styles.driftTitle}>How the caption changed</h3>
        <p>{drift.said ?? drift.reason ?? "Not compared."}</p>
        {tn.quoted ? <p className={styles.evidence}>Both quotes were found word for word in the captions they are credited to.</p> : null}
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

function FoundLine({ rows, receipt, raws }: { rows: ReturnType<typeof upstream>; receipt: ReceiptData; raws: Raws }) {
  return (
    <div className={styles.lineCol}>
      {rows.headwater ? (
        <div className={styles.source} id={`row-${rows.headwater.key}`}>
          <Stop row={rows.headwater} receipt={receipt} raws={raws} label="Earliest confirmed copy" />
        </div>
      ) : null}
      <ol className={styles.line} aria-label="Later copies, oldest first, down to the post you traced">
        {rows.between.map((row) => (
          <li key={row.key} id={`row-${row.key}`} className={styles.stop}>
            <Stop row={row} receipt={receipt} raws={raws} />
          </li>
        ))}
        <li id="row-viral_post" className={styles.stop} data-traced>
          <Stop row={rows.traced} receipt={receipt} raws={raws} label="The post you traced" />
        </li>
      </ol>
      <SetAside rows={rows.setAside} receipt={receipt} raws={raws} />
    </div>
  );
}

function SetAside({ rows, receipt, raws }: { rows: ListRow[]; receipt: ReceiptData; raws: Raws }) {
  if (rows.length === 0) return null;
  return (
    <div className={styles.aside}>
      <h3 className={styles.asideTitle}>Checked and set aside</h3>
      <ul>
        {rows.map((row) => (
          <li key={row.key} id={`row-${row.key}`}>
            <p className={styles.stopLabel}>{row.match && !row.match.confirmed ? "Not the same image" : row.title}</p>
            {row.said ? <p className={styles.asideSaid}>{quoted(row.said)}</p> : null}
            {row.who || row.when ? <p className={styles.meta}>{[row.who, row.when].filter(Boolean).join(" · ")}</p> : null}
            <Provenance row={row} receipt={receipt} raws={raws} />
            {row.match ? <p className={styles.evidence}>{row.match.text.replace(/^Not the same image\.\s*/, "")}</p> : null}
            {row.reason && row.state !== "result" ? <p className={styles.evidence}>{row.reason}</p> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function NegativeLine({ traced, receipt, searches, raws }: { traced: ListRow; receipt: ReceiptData; searches: SearchLine[]; raws: Raws }) {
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
              {w.searches} search{w.searches === 1 ? "" : "es"}, {w.results === 0 ? "nothing returned" : `${w.results} post${w.results === 1 ? "" : "s"} returned, none the same image`}
              {w.failed > 0 ? `, ${w.failed} failed` : ""}
            </p>
          </li>
        ))}
        <li id="row-viral_post" className={styles.stop} data-traced>
          <Stop row={traced} receipt={receipt} raws={raws} label="The post you traced" />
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
  return (
    <details className={styles.searches} open={receipt.headwater.state !== "result"}>
      <summary>
        {summary}. <span className={styles.whenClosed}>Show each one.</span>
        <span className={styles.whenOpen}>Hide.</span>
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
                  <li key={w.callId}>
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
  return (
    <footer className={styles.footer}>
      <dl className={styles.facts}>
        <div>
          <dt>Searched</dt>
          <dd>
            {sources.length > 0 ? `${sources.join(", ")}. ` : ""}
            {receipt.viral_post.posted_at ? "Windows back from the post" : "Windows back from when you traced it"}: {s.windows.map((w) => w.label).join(", ") || "none"}.
            {queriesSentText(receipt, searches)}
            <SearchList searches={searches} receipt={receipt} raws={raws} />
          </dd>
        </div>
        <div>
          <dt>Candidates</dt>
          <dd>
            {c.found} found, {c.earlier_than_viral} earlier than the post, {c.compared} compared, {c.verified} confirmed as the same image
            {c.not_compared > 0 ? `, ${c.not_compared} not compared` : ""}.
          </dd>
        </div>
        <div>
          <dt>Not covered</dt>
          <dd>{s.not_covered.join(", ")}.</dd>
        </div>
        {receipt.notes.length > 0 ? (
          <div>
            <dt>Notes</dt>
            <dd>
              {receipt.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Receipt</dt>
          <dd>
            <span className={styles.mono}>{receipt.receipt_id}</span>, {formatWhen(receipt.created_at)}.{timing ? ` ${timing}` : ""}
          </dd>
        </div>
      </dl>
      <p className={styles.verdict}>A receipt says where a post came from, not whether it is true. Image matches are confirmed by local code, not by a model.</p>
    </footer>
  );
}

function FinishedReceipt({ receipt, raws }: { receipt: ReceiptData; raws: Raws }) {
  const model = buildModel(receipt, raws);
  const rows = upstream(receipt, model.list);
  const h = model.headline;
  const banner = sampleBannerText(receipt);
  const amps = rows.amplifiers;
  return (
    <>
      {banner ? (
        <p className={styles.banner} role="note">
          <strong>Sample subnet data.</strong> {banner}
        </p>
      ) : null}
      <div className={styles.hero}>
        {h.found ? <FoundAnswer h={h} receipt={receipt} drift={rows.drift} raws={raws} /> : <NegativeAnswer h={h} receipt={receipt} searches={model.searches} />}
        {h.found ? <FoundLine rows={rows} receipt={receipt} raws={raws} /> : <NegativeLine traced={rows.traced} receipt={receipt} searches={model.searches} raws={raws} />}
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
            <ul className={styles.accounts}>
              {amps.details.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
          <Provenance row={amps} receipt={receipt} raws={raws} />
        </Section>
        <Section title="What the image shows">
          {rows.describe.said ? <p className={styles.asideSaid}>{quoted(rows.describe.said)}</p> : <p>{rows.describe.reason}</p>}
          {rows.describe.details.map((line) => (
            <p key={line} className={styles.meta}>
              {line}
            </p>
          ))}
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

export function Receipt({ state }: { state: TraceState }) {
  const events = state.status === "running" || state.status === "finished" ? state.events : [];
  const view: ReceiptView = foldEvents(events);
  const { outcome } = view;
  const phase = state.status === "idle" || state.status === "rejected" ? "idle" : outcome.kind;
  const receipt = view.receipt;

  return (
    <section id="receipt" className={styles.receipt} data-phase={phase} aria-labelledby="receipt-heading">
      <h2 id="receipt-heading" className="visually-hidden">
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
        {outcome.kind === "done" && receipt ? <FinishedReceipt receipt={receipt} raws={view.raws} /> : null}
        {outcome.kind === "done" && !receipt ? <p className={styles.statusLead}>The trace finished without a receipt.</p> : null}
      </div>
      {phase === "idle" || phase === "unavailable" ? <Coverage /> : null}
    </section>
  );
}
