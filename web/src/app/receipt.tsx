"use client";

import type { Receipt as ReceiptData } from "@headwater/core";

import { buildModel, formatWhen, groupSearches, timingLine, type Headline as HeadlineData, type ListRow, type SearchLine } from "@/lib/receipt-list";
import { foldEvents, type ReceiptView, type RowView } from "@/lib/receipt-view";

import styles from "./receipt.module.css";
import type { TraceState } from "./use-trace";

const RAW_ROUTE = "/api/raw/";

/** Opens the stored raw document. The stream carries it, so the link works on any server instance. */
function RawLink({ url, doc, children }: { url: string; doc: unknown; children: React.ReactNode }) {
  if (!url.startsWith(RAW_ROUTE)) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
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

/** What kind of subnet answer this receipt carries, for the banner. */
function SampleBanner({ receipt }: { receipt: ReceiptData }) {
  if (!receipt.fixture) return null;
  const recorded = receipt.fixture_kinds.includes("recorded");
  const handWritten = receipt.fixture_kinds.includes("hand_written");
  return (
    <div className={styles.banner} role="note">
      <p className={styles.bannerTitle}>Sample subnet data</p>
      <p>
        {handWritten
          ? "The search results and model answers on this receipt were written by hand from the subnets' API documentation. They are not real responses."
          : "The subnet answers on this receipt were replayed from earlier recordings."}
        {recorded && handWritten ? " Some were replayed from recordings." : ""} The image matching ran for real, on this server, on real photographs. Three of the matched images are copies we made of one real public-domain scan (a crop, a blurred resize and a bordered frame) to stand in for re-uploads.
      </p>
    </div>
  );
}

function Tag({ children }: { children: React.ReactNode }) {
  return <span className={styles.tag}>{children}</span>;
}

/** One link to a stored raw response. Every subnet call on the receipt is opened through one of these. */
function CallLink({ receipt, raws, callId, label, detail }: { receipt: ReceiptData; raws: Record<string, unknown>; callId: string; label: string; detail?: string }) {
  const call = receipt.calls.find((c) => c.call_id === callId);
  if (!call?.raw_response_url) return null;
  return (
    <p className={styles.rawLink}>
      <RawLink url={call.raw_response_url} doc={raws[call.call_id]}>
        {label}
      </RawLink>{" "}
      <Tag>{detail ?? call.endpoint}</Tag>
    </p>
  );
}

function ListItem({ row, receipt, raws }: { row: ListRow; receipt: ReceiptData; raws: Record<string, unknown> }) {
  const sample = row.callIds.some((id) => receipt.calls.find((c) => c.call_id === id)?.mode === "fixture");
  const quiet = row.state !== "result";
  return (
    <li id={`row-${row.key}`} className={styles.item} data-headwater={row.isHeadwater || undefined} data-rejected={row.rejected || undefined}>
      <p className={styles.rowLabel}>
        {row.title}
        {row.platform ? <Tag>{row.platform}</Tag> : null}
        {row.source ? <Tag>{row.source}</Tag> : null}
        {sample ? <Tag>sample data</Tag> : null}
      </p>
      {row.said ? <p className={styles.said}>{row.said}</p> : null}
      {row.who || row.when ? (
        <p className={styles.meta}>{[row.who, row.when].filter(Boolean).join(" · ")}</p>
      ) : null}
      {row.match ? (
        <p className={styles.match}>
          <span className={styles.matchTag}>Image match, run locally</span> {row.match.text}
        </p>
      ) : null}
      {row.details.map((line) => (
        <p key={line} className={styles.meta}>
          {line}
        </p>
      ))}
      {quiet && row.reason ? <p className={styles.reason}>{row.reason}</p> : null}
      {row.callIds.map((id, i) => (
        <CallLink
          key={id}
          receipt={receipt}
          raws={raws}
          callId={id}
          label={row.callIds.length > 1 ? `Open raw response ${i + 1} of ${row.callIds.length}` : "Open raw response"}
        />
      ))}
    </li>
  );
}

function Headline({ h }: { h: HeadlineData }) {
  if (!h.found) {
    return (
      <div className={styles.headline}>
        <p className={styles.kicker}>Earliest copy</p>
        <p className={styles.lead}>{h.text}</p>
        {h.reason ? <p>{h.reason}</p> : null}
      </div>
    );
  }
  return (
    <div className={styles.headline}>
      <p className={styles.kicker}>Earliest copy found</p>
      <p className={styles.lead}>
        {h.who ? `${h.who} on ${h.platform ?? "the web"}` : (h.platform ?? "An earlier post")}, {h.when}
      </p>
      {h.gap ? <p>{h.gap} before the post you traced.</p> : null}
      {h.copyId ? (
        <p className={styles.meta}>
          <a href={`#row-${h.copyId}`}>What it said and how it was matched</a>
        </p>
      ) : null}
    </div>
  );
}

function SearchList({ searches, receipt, raws }: { searches: SearchLine[]; receipt: ReceiptData; raws: Record<string, unknown> }) {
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
          <li key={`${g.platform}|${g.source}|${g.query}`}>
            <p className={styles.meta}>
              {g.platform} · {g.source} · “{g.query}”
            </p>
            <ul className={styles.windows}>
              {g.windows.map((w) => {
                const call = receipt.calls.find((c) => c.call_id === w.callId);
                return (
                  <li key={w.callId}>
                    {call?.raw_response_url ? (
                      <RawLink url={call.raw_response_url} doc={raws[w.callId]}>
                        {w.label}
                      </RawLink>
                    ) : (
                      w.label
                    )}
                    : {w.outcome}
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

function Searched({ receipt, searches, raws }: { receipt: ReceiptData; searches: SearchLine[]; raws: Record<string, unknown> }) {
  const s = receipt.searched;
  const c = s.candidates;
  const sources = [...new Set(s.sources.filter((x) => x.calls > 0).map((x) => `${x.platform === "web" ? "the web" : x.platform === "x" ? "X" : "Reddit"} via ${x.subnet === "desearch" ? "Desearch (SN22)" : "Data Universe (SN13)"}`))];
  return (
    <dl className={styles.facts}>
      <div>
        <dt>Searched</dt>
        <dd>
          {sources.length > 0 ? `${sources.join(", ")}. ` : ""}
          {receipt.viral_post.posted_at ? "Windows back from the post" : "Windows back from when you traced it"}: {s.windows.map((w) => w.label).join(", ") || "none"}.
          {s.queries_sent.length > 0 ? ` Queries sent: ${s.queries_sent.join("; ")}.` : ""}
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
    </dl>
  );
}

function FinishedReceipt({ receipt, raws }: { receipt: ReceiptData; raws: Record<string, unknown> }) {
  const model = buildModel(receipt, raws);
  const timing = timingLine(receipt);
  return (
    <>
      <SampleBanner receipt={receipt} />
      <Headline h={model.headline} />
      <div>
        <h3 className={styles.sub}>The trace</h3>
        <ol className={styles.rows}>
          {model.list.map((row) => (
            <ListItem key={row.key} row={row} receipt={receipt} raws={raws} />
          ))}
        </ol>
      </div>
      <Searched receipt={receipt} searches={model.searches} raws={raws} />
      {receipt.notes.length > 0 ? (
        <ul className={styles.notes}>
          {receipt.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
      <p className={styles.fine}>
        Receipt {receipt.receipt_id}, {formatWhen(receipt.created_at)}.{timing ? ` ${timing}` : ""}
      </p>
      <p className={styles.fine}>A receipt says where a post came from, not whether it is true. Image matches are confirmed by local code, not by a model.</p>
    </>
  );
}

function Progress({ rows, sample }: { rows: RowView[]; sample: boolean }) {
  return (
    <ol className={styles.rows}>
      {rows.map((row) => (
        <li key={row.rowId} className={styles.item}>
          <p className={styles.rowLabel}>
            {row.label}
            {sample ? <Tag>sample data</Tag> : row.subnet ? <Tag>{row.subnet.netuid !== null ? `SN${row.subnet.netuid} ` : ""}{row.subnet.name}</Tag> : null}
          </p>
          <p className={styles.meta}>{row.summary ?? "Waiting…"}</p>
        </li>
      ))}
    </ol>
  );
}

const IDLE = {
  lead: "No trace yet.",
  intro:
    "The receipt lists the earliest copy found on X, Reddit and the web, what the first poster said, and how the caption changed. Each line links to the raw response from the subnet call behind it.",
  sources:
    "Desearch (SN22) searches X and the web. Data Universe (SN13) searches X and Reddit. Chutes (SN64) reads the image and the captions.",
};

function Coverage() {
  return (
    <>
      <dl className={styles.facts}>
        <div>
          <dt>Sources</dt>
          <dd>{IDLE.sources} All three are Bittensor subnets.</dd>
        </div>
        <div>
          <dt>Not covered</dt>
          <dd>Facebook, Instagram, TikTok and Telegram.</dd>
        </div>
      </dl>
      <p className={styles.fine}>Image matches are confirmed by local code, not by a model. A receipt says where a post came from, not whether it is true.</p>
    </>
  );
}

export function Receipt({ state }: { state: TraceState }) {
  const events = state.status === "running" || state.status === "finished" ? state.events : [];
  const view: ReceiptView = foldEvents(events);
  const { outcome } = view;
  const phase = state.status === "idle" || state.status === "rejected" ? "idle" : outcome.kind;
  const receipt = view.receipt;

  return (
    <section className={styles.receipt} aria-labelledby="receipt-heading">
      <h2 id="receipt-heading" className={styles.title}>
        Receipt
      </h2>
      <div className={styles.body}>
        <div aria-live="polite" className={styles.stack}>
          {phase === "idle" ? (
            <>
              <p className={styles.lead}>{IDLE.lead}</p>
              <p>{IDLE.intro}</p>
            </>
          ) : null}
          {phase === "running" ? <p className={styles.lead}>{view.source === "sample" ? "Replaying sample subnet data…" : "Tracing…"}</p> : null}
          {phase === "running" && view.rows.length > 0 ? <Progress rows={view.rows} sample={view.source === "sample"} /> : null}
          {outcome.kind === "unavailable" ? (
            <>
              <p className={styles.lead}>Nothing was traced.</p>
              <p>{outcome.reason} No subnet was called and no receipt was made.</p>
            </>
          ) : null}
          {outcome.kind === "error" ? (
            <>
              <p className={styles.lead}>The trace stopped.</p>
              <p>{outcome.message}</p>
            </>
          ) : null}
          {outcome.kind === "done" && receipt ? <FinishedReceipt receipt={receipt} raws={view.raws} /> : null}
          {outcome.kind === "done" && !receipt ? <p className={styles.lead}>The trace finished without a receipt.</p> : null}
        </div>
        {phase === "idle" || phase === "unavailable" ? <Coverage /> : null}
      </div>
    </section>
  );
}
