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

/** Present tense only once `pipelineConnected` is true; until then the page says what will happen. */
const COPY = {
  connected: {
    lead: "No trace yet.",
    status: null,
    intro:
      "The receipt lists the earliest copy found on X, Reddit and the web, what the first poster said, and how the caption changed. Each line links to the raw response from the subnet call behind it.",
    sources:
      "Desearch (SN22) searches X and the web. Data Universe (SN13) searches X and Reddit. Chutes (SN64) reads the image and the captions.",
    matches: "Image matches are confirmed by local code, not by a model.",
  },
  notConnected: {
    lead: "Not connected yet.",
    status: "The subnet pipeline is still being built, so a trace returns no results.",
    intro:
      "Once it is connected, the receipt will list the earliest copy found on X, Reddit and the web, what the first poster said, and how the caption changed. Each line will link to the raw response from the subnet call behind it.",
    sources:
      "Desearch (SN22) will search X and the web. Data Universe (SN13) will search X and Reddit. Chutes (SN64) will read the image and the captions.",
    matches: "Image matches will be confirmed by local code, not by a model.",
  },
} as const;

type Copy = (typeof COPY)[keyof typeof COPY];

/** What was searched and what was not: part of every receipt, including the empty one. */
function Coverage({ copy }: { copy: Copy }) {
  return (
    <>
      <dl className={styles.facts}>
        <div>
          <dt>Sources</dt>
          <dd>{copy.sources} All three are Bittensor subnets.</dd>
        </div>
        <div>
          <dt>Not covered</dt>
          <dd>Facebook, Instagram, TikTok and Telegram.</dd>
        </div>
      </dl>
      <p className={styles.fine}>
        {copy.matches} A receipt says where a post came from, not whether it is true.
      </p>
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
  const { outcome } = view;
  const idle = state.status === "idle" || state.status === "rejected";
  const phase = idle ? "idle" : outcome.kind;
  const copy = pipelineConnected ? COPY.connected : COPY.notConnected;

  return (
    <section className={styles.receipt} aria-labelledby="receipt-heading">
      <h2 id="receipt-heading" className={styles.title}>
        Receipt
      </h2>
      <div className={styles.body}>
        <div aria-live="polite" className={styles.stack}>
          {phase === "idle" ? (
            <>
              <p className={styles.lead}>{copy.lead}</p>
              {copy.status ? <p>{copy.status}</p> : null}
              <p>{copy.intro}</p>
            </>
          ) : null}
          {phase === "running" ? <p className={styles.lead}>Tracing…</p> : null}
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
        </div>
        {phase === "running" ? null : <Coverage copy={copy} />}
      </div>
    </section>
  );
}
