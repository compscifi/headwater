import { foldEvents, type RowView } from "@/lib/receipt-view";

import styles from "./receipt.module.css";
import type { TraceState } from "./use-trace";

function Row({ row }: { row: RowView }) {
  return (
    <li className={styles.row}>
      <p className={styles.rowLabel}>
        {row.label}
        {row.subnet ? (
          <span className={styles.tag}>
            {row.subnet.name} · SN{row.subnet.netuid}
          </span>
        ) : null}
      </p>
      <p className={styles.rowBody}>{row.summary ?? "Waiting for the subnet…"}</p>
      {row.calls.length > 0 ? (
        <ul className={styles.calls}>
          {row.calls.map((call) => (
            <li key={call.callId}>
              <a href={call.rawResponseUrl} target="_blank" rel="noreferrer">
                Raw response
              </a>{" "}
              <span className={styles.tag}>
                {call.subnet.name} · SN{call.subnet.netuid}
                {call.platform ? ` · ${call.platform}` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function EmptyReceipt({ pipelineConnected }: { pipelineConnected: boolean }) {
  return (
    <>
      <p className={styles.lead}>No trace yet.</p>
      <p>
        The receipt lists the earliest copy found on X, Reddit and the web, what the first poster
        said, and how the caption changed. Each line links to the raw response from the subnet call
        behind it.
      </p>
      <dl className={styles.facts}>
        <div>
          <dt>Sources</dt>
          <dd>
            Desearch (SN22) searches X and the web. Data Universe (SN13) searches X and Reddit.
            Chutes (SN64) reads the image and the captions. All three are Bittensor subnets.
          </dd>
        </div>
        <div>
          <dt>Not covered</dt>
          <dd>Facebook, Instagram, TikTok and Telegram.</dd>
        </div>
      </dl>
      <p className={styles.fine}>
        Image matches are confirmed by local code, not by a model. A receipt says where a post
        came from, not whether it is true.
      </p>
      {pipelineConnected ? null : (
        <p className={styles.status}>
          Not connected yet. The subnet pipeline is still being built, so a trace returns no
          results.
        </p>
      )}
    </>
  );
}

export function Receipt({
  state,
  pipelineConnected,
}: {
  state: TraceState;
  pipelineConnected: boolean;
}) {
  const events = state.status === "running" || state.status === "finished" ? state.events : [];
  const view = foldEvents(events);
  const idle = state.status === "idle" || state.status === "rejected";
  const { outcome } = view;

  return (
    <section className={styles.receipt} aria-labelledby="receipt-heading">
      <h2 id="receipt-heading" className={styles.title}>
        Receipt
      </h2>
      <div aria-live="polite" className={styles.body}>
        {idle ? (
          <EmptyReceipt pipelineConnected={pipelineConnected} />
        ) : (
          <>
            {outcome.kind === "running" ? <p className={styles.lead}>Tracing…</p> : null}
            {outcome.kind === "unavailable" ? (
              <>
                <p className={styles.lead}>Nothing was traced.</p>
                <p>{outcome.reason} No subnet was called, so there is nothing to show.</p>
              </>
            ) : null}
            {outcome.kind === "error" ? (
              <>
                <p className={styles.lead}>The trace stopped.</p>
                <p>{outcome.message}</p>
              </>
            ) : null}
            {outcome.kind === "done" && view.rows.length === 0 ? (
              <p className={styles.lead}>The trace finished without any rows.</p>
            ) : null}
            {view.rows.length > 0 ? (
              <ol className={styles.rows}>
                {view.rows.map((row) => (
                  <Row key={row.rowId} row={row} />
                ))}
              </ol>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
