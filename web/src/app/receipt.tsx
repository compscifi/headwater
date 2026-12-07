"use client";

import type { Receipt as ReceiptData } from "@headwater/core";

import { buildList, formatWhen, headline, type ListRow } from "@/lib/receipt-list";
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
        {recorded && handWritten ? " Some were replayed from recordings." : ""} The image matching ran for real, on this server, on real photographs.
      </p>
    </div>
  );
}

function Tag({ children }: { children: React.ReactNode }) {
  return <span className={styles.tag}>{children}</span>;
}

function ListItem({ row, receipt, raws }: { row: ListRow; receipt: ReceiptData; raws: Record<string, unknown> }) {
  const call = row.callId ? receipt.calls.find((c) => c.call_id === row.callId) : undefined;
  const sample = call?.mode === "fixture";
  const quiet = row.state !== "result";
  return (
    <li className={styles.item} data-headwater={row.isHeadwater || undefined}>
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
        <p className={styles.match} data-confirmed={row.match.confirmed || undefined}>
          <span className={styles.matchTag}>Image match, run locally</span> {row.match.text}
        </p>
      ) : null}
      {row.details.map((line) => (
        <p key={line} className={styles.meta}>
          {line}
        </p>
      ))}
      {quiet && row.reason ? <p className={styles.reason}>{row.reason}</p> : null}
      {call?.raw_response_url ? (
        <p className={styles.rawLink}>
          <RawLink url={call.raw_response_url} doc={raws[call.call_id]}>
            Open raw response
          </RawLink>{" "}
          <Tag>{call.endpoint}</Tag>
        </p>
      ) : null}
    </li>
  );
}

function Headline({ receipt, raws }: { receipt: ReceiptData; raws: Record<string, unknown> }) {
  const h = headline(receipt);
  if (!h.found) {
    return (
      <div className={styles.headline}>
        <p className={styles.kicker}>Earliest copy</p>
        <p className={styles.lead}>{h.text}</p>
        {h.reason ? <p>{h.reason}</p> : null}
      </div>
    );
  }
  const call = h.callId ? receipt.calls.find((c) => c.call_id === h.callId) : undefined;
  return (
    <div className={styles.headline}>
      <p className={styles.kicker}>Earliest copy found</p>
      <p className={styles.lead}>
        {h.who ? `${h.who} on ${h.platform ?? "the web"}` : (h.platform ?? "An earlier post")}, {h.when}
      </p>
      {h.gap ? <p>{h.gap} before the post you traced.</p> : null}
      {h.said ? <p className={styles.said}>{h.said}</p> : null}
      {h.match ? (
        <p className={styles.match} data-confirmed>
          <span className={styles.matchTag}>Image match, run locally</span> {h.match}
        </p>
      ) : null}
      {call?.raw_response_url ? (
        <p className={styles.rawLink}>
          <RawLink url={call.raw_response_url} doc={raws[call.call_id]}>
            Open raw response
          </RawLink>{" "}
          {h.source ? <Tag>{h.source}</Tag> : null}
        </p>
      ) : null}
    </div>
  );
}

function Searched({ receipt }: { receipt: ReceiptData }) {
  const s = receipt.searched;
  const c = s.candidates;
  const sources = [...new Set(s.sources.filter((x) => x.calls > 0).map((x) => `${x.platform === "web" ? "the web" : x.platform === "x" ? "X" : "Reddit"} via ${x.subnet === "desearch" ? "Desearch (SN22)" : "Data Universe (SN13)"}`))];
  return (
    <dl className={styles.facts}>
      <div>
        <dt>Searched</dt>
        <dd>
          {sources.length > 0 ? `${sources.join(", ")}. ` : ""}
          Windows back from the post: {s.windows.map((w) => w.label).join(", ") || "none"}.
          {s.queries.length > 0 ? ` Queries: ${s.queries.slice(0, 4).join("; ")}.` : ""}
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
  const list = buildList(receipt);
  return (
    <>
      <SampleBanner receipt={receipt} />
      <Headline receipt={receipt} raws={raws} />
      <div>
        <h3 className={styles.sub}>The trace</h3>
        <ol className={styles.rows}>
          {list.map((row) => (
            <ListItem key={row.key} row={row} receipt={receipt} raws={raws} />
          ))}
        </ol>
      </div>
      <Searched receipt={receipt} />
      {receipt.notes.length > 0 ? (
        <ul className={styles.notes}>
          {receipt.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
      <p className={styles.fine}>
        Receipt {receipt.receipt_id}, {formatWhen(receipt.created_at)}. Finished in {(receipt.timings.total_ms / 1000).toFixed(1)} s.
      </p>
      <p className={styles.fine}>A receipt says where a post came from, not whether it is true. Image matches are confirmed by local code, not by a model.</p>
    </>
  );
}

function Progress({ rows }: { rows: RowView[] }) {
  return (
    <ol className={styles.rows}>
      {rows.map((row) => (
        <li key={row.rowId} className={styles.item}>
          <p className={styles.rowLabel}>
            {row.label}
            {row.subnet ? <Tag>{row.subnet.netuid !== null ? `SN${row.subnet.netuid} ` : ""}{row.subnet.name}</Tag> : null}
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
          {phase === "running" ? <p className={styles.lead}>Tracing…</p> : null}
          {phase === "running" && view.rows.length > 0 ? <Progress rows={view.rows} /> : null}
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
