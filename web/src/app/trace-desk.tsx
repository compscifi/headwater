"use client";

import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent } from "react";

import type { PublicChip } from "@/lib/chips";
import { ACCEPTED_IMAGE_TYPES, parseLink, parseUpload } from "@/lib/trace-input";

import { HomeLegend } from "./home-legend";
import { Receipt } from "./receipt";
import styles from "./trace-desk.module.css";
import { useTrace } from "./use-trace";

function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** What each subnet does in a live trace. Every role here is a call core makes: see "Pipeline" in core/README.md. */
const SUBNETS = [
  { netuid: 22, name: "Desearch", role: "Searches X posts and the web, then finds who posted matching text next." },
  { netuid: 13, name: "Macrocosmos Data Universe", role: "Searches X and Reddit posts over the same dates." },
  { netuid: 64, name: "Chutes", role: "Runs the models that read the image, write the searches and compare captions." },
] as const;

export function TraceDesk({ chips }: { chips: PublicChip[] }) {
  const ids = useId();
  const labelId = `${ids}-label`;
  const linkId = `${ids}-link`;
  const hintId = `${ids}-hint`;
  const messageId = `${ids}-message`;
  const fileRef = useRef<HTMLInputElement>(null);

  const [link, setLink] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [lastChip, setLastChip] = useState<string | null>(null);
  const [uploadUrl, setUploadUrl] = useState<string | null>(null);
  const { state, start, reset, stop, retry } = useTrace();

  const running = state.status === "running";
  const refusal = state.status === "rejected" ? state : null;
  // Only the reader's own input is an error. A refusal that names its cause (offline, busy) is a calm notice.
  const notice = !inputError && refusal?.code ? refusal.message : null;
  const error = inputError ?? (refusal && !refusal.code ? refusal.message : null);
  const message = error ?? notice;
  const hasReceipt = state.status === "running" || state.status === "finished";
  const others = chips.filter((chip) => chip.id !== lastChip);

  // The browser's own copy of an uploaded image, so the receipt can show what was traced. Released when replaced.
  useEffect(() => () => {
    if (uploadUrl) URL.revokeObjectURL(uploadUrl);
  }, [uploadUrl]);

  // A new trace takes the reader to the receipt once, so the gauge sits at the top while the line draws below it.
  // On a wide screen the page only moves if the receipt would start below the fold.
  useEffect(() => {
    if (state.status !== "running") return;
    const receipt = document.getElementById("receipt");
    if (!receipt) return;
    const narrow = window.matchMedia("(max-width: 599.98px)").matches;
    if (!narrow && receipt.getBoundingClientRect().top < window.innerHeight * 0.6) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    receipt.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  }, [state.status]);

  function traceFile(next: File) {
    setInputError(null);
    setLastChip(null);
    setUploadUrl(URL.createObjectURL(next));
    void start({ file: next });
  }

  /** A chosen or dropped image is traced at once: there is nothing else to fill in. */
  function chooseFile(next: File | undefined) {
    if (!next) return;
    const parsed = parseUpload(next, { allowGenericType: true });
    if (!parsed.ok) {
      setInputError(parsed.error);
      return;
    }
    setFile(next);
    setLink("");
    traceFile(next);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (file) {
      traceFile(file);
      return;
    }
    const parsed = parseLink(link);
    if (!parsed.ok) {
      setInputError(parsed.error);
      return;
    }
    setInputError(null);
    setLastChip(null);
    setUploadUrl(null);
    void start({ link });
  }

  function runChip(id: string) {
    setFile(null);
    setLink("");
    setInputError(null);
    setLastChip(id);
    setUploadUrl(null);
    void start({ chip: id });
  }

  function onDrop(event: DragEvent<HTMLFormElement>) {
    event.preventDefault();
    setDragging(false);
    chooseFile(event.dataTransfer.files[0]);
  }

  return (
    <>
      <form
        className={styles.form}
        data-dragging={dragging || undefined}
        onSubmit={submit}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={onDrop}
        noValidate
      >
        <label id={labelId} htmlFor={file ? undefined : linkId} className="visually-hidden">
          Post link or image
        </label>
        <div className={styles.field} data-invalid={inputError ? true : undefined}>
          {file ? (
            <div className={styles.fileToken} role="group" aria-labelledby={labelId}>
              <span className={styles.fileName}>{file.name}</span>
              <span className={styles.fileSize}>{formatBytes(file.size)}</span>
              <button
                type="button"
                className={`pill ${styles.remove}`}
                aria-label={`Remove ${file.name}`}
                onClick={() => {
                  setFile(null);
                  if (!running) reset();
                }}
              >
                Remove
              </button>
            </div>
          ) : (
            <input
              id={linkId}
              className={styles.input}
              type="url"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="Paste a post link"
              value={link}
              onChange={(event) => {
                const value = event.target.value;
                setLink(value);
                if (inputError) setInputError(null);
                // A refusal goes stale on the next edit; an emptied field clears the receipt.
                if (state.status === "rejected" || (state.status === "finished" && !value.trim())) {
                  reset();
                }
              }}
              aria-invalid={inputError ? true : undefined}
              aria-describedby={message ? `${hintId} ${messageId}` : hintId}
            />
          )}
          <button type="submit" className={styles.primary} disabled={running}>
            {running ? "Tracing…" : "Trace"}
          </button>
        </div>
        <div className={styles.hint}>
          <p id={hintId}>An X, Reddit or image link</p>
          <button type="button" className="pill" disabled={running} onClick={() => fileRef.current?.click()}>
            <span className={styles.pointerOnly}>Drop or choose an image</span>
            <span className={styles.touchOnly}>Choose an image</span>
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPTED_IMAGE_TYPES.join(",")}
          className="visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            chooseFile(event.target.files?.[0]);
            // So choosing the same file again still starts a trace.
            event.target.value = "";
          }}
        />
        {error ? (
          <p id={messageId} className={styles.error} role="alert">
            {error}
          </p>
        ) : notice ? (
          <p id={messageId} className={styles.notice} role="status">
            {notice}
          </p>
        ) : null}
      </form>

      {hasReceipt ? (
        // With a receipt on the page, the other examples stay one tap away as a single quiet row.
        others.length > 0 ? (
          <div className={styles.also} role="group" aria-label="Other examples">
            <span>Also try</span>
            {others.map((chip) => (
              <button key={chip.id} type="button" className="pill" disabled={running} onClick={() => runChip(chip.id)}>
                {chip.label}
              </button>
            ))}
          </div>
        ) : null
      ) : (
        <div className={styles.idle}>
          <div className={styles.main}>
            <section aria-labelledby={`${ids}-examples`}>
              <h2 id={`${ids}-examples`} className={styles.label}>
                Examples
              </h2>
              <ul className={styles.chips}>
                {chips.map((chip) => (
                  <li key={chip.id}>
                    <button
                      type="button"
                      className={styles.chip}
                      disabled={running}
                      title={chip.note}
                      onClick={() => runChip(chip.id)}
                    >
                      <span className={styles.chipLabel}>{chip.label}</span>
                      <span className={styles.chipNote}>{chip.source === "sample" ? "Offline" : "Live"}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
            <section aria-labelledby={`${ids}-subnets`}>
              <h2 id={`${ids}-subnets`} className={styles.label}>
                A live trace calls three Bittensor subnets
              </h2>
              <dl className={styles.subnets}>
                {SUBNETS.map((s) => (
                  <div key={s.netuid}>
                    <dt>
                      <span className={styles.netuid}>SN{s.netuid}</span> {s.name}
                    </dt>
                    <dd>{s.role}</dd>
                  </div>
                ))}
              </dl>
              <p className={styles.coverage}>Not covered: Facebook, Instagram, TikTok, Telegram.</p>
            </section>
          </div>
          <HomeLegend className={styles.legend} />
        </div>
      )}

      <Receipt state={state} uploadUrl={uploadUrl} onStop={stop} onRetry={retry} />
    </>
  );
}
