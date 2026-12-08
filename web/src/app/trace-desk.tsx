"use client";

import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent } from "react";

import type { PublicChip } from "@/lib/chips";
import { ACCEPTED_IMAGE_TYPES, parseLink, parseUpload } from "@/lib/trace-input";

import { Receipt } from "./receipt";
import styles from "./trace-desk.module.css";
import { useTrace } from "./use-trace";

function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Why an example can't run here, from the server's own reason. */
function lockText(chip: PublicChip): string | null {
  if (chip.locked === "needs_keys") return "needs live keys";
  if (chip.locked === "unconfirmed") return "not yet confirmed in a live run";
  return null;
}

/** The second line under an example: a short note if it has one, and whether it can run here. */
function chipCaption(chip: PublicChip): string | null {
  const parts = [
    chip.note.length <= 40 ? chip.note : null,
    lockText(chip) ?? (chip.source === "sample" ? "sample data" : null),
  ].filter(Boolean);
  if (parts.length === 0) return null;
  const text = parts.join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Live keys are set but some examples have not yet hit in a recorded live run. */
function unconfirmedNote(chips: PublicChip[]): string {
  return chips.some((chip) => chip.locked === "unconfirmed") ? " Those marked “not yet confirmed” run after a recorded live run finds their earlier copy." : "";
}

/** What the examples are, true in either mode. */
function examplesHint(chips: PublicChip[], mode: "sample" | "live"): string {
  if (mode === "sample") {
    return "Sample examples replay hand-written subnet answers; the image matching on them runs for real. The rest trace real public posts and images and need live subnet keys.";
  }
  if (chips.some((chip) => chip.source === "sample")) {
    return `Sample examples replay hand-written subnet answers. The others trace real public posts and images.${unconfirmedNote(chips)}`;
  }
  return `Each traces a real public post or image.${unconfirmedNote(chips)}`;
}

export function TraceDesk({ chips, mode }: { chips: PublicChip[]; mode: "sample" | "live" }) {
  const ids = useId();
  const labelId = `${ids}-label`;
  const linkId = `${ids}-link`;
  const hintId = `${ids}-hint`;
  const errorId = `${ids}-error`;
  const fileRef = useRef<HTMLInputElement>(null);

  const [link, setLink] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [lastChip, setLastChip] = useState<string | null>(null);
  const [uploadUrl, setUploadUrl] = useState<string | null>(null);
  const { state, start, reset } = useTrace();

  const running = state.status === "running";
  const shownError = inputError ?? (state.status === "rejected" ? state.message : null);
  const hasReceipt = state.status === "running" || state.status === "finished";
  const others = chips.filter((chip) => chip.runnable && chip.id !== lastChip);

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

  function chooseFile(next: File | undefined) {
    if (!next) return;
    const parsed = parseUpload(next, { allowGenericType: true });
    if (!parsed.ok) {
      setInputError(parsed.error);
      return;
    }
    setInputError(null);
    setFile(next);
  }

  function clearFile() {
    setFile(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (file) {
      setInputError(null);
      setLastChip(null);
      setUploadUrl(URL.createObjectURL(file));
      void start({ file });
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
    clearFile();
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
        {/* Only the reader's own input turns the field red; a server refusal (a busy limit, say) is shown below it. */}
        <div className={styles.field} data-invalid={inputError ? true : undefined}>
          {file ? (
            <div className={styles.fileToken} role="group" aria-labelledby={labelId}>
              <span className={styles.fileName}>{file.name}</span>
              <span className={styles.fileSize}>{formatBytes(file.size)}</span>
              <button
                type="button"
                className={styles.textButton}
                aria-label={`Remove ${file.name}`}
                onClick={() => {
                  clearFile();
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
                // A server refusal goes stale on the next edit; an emptied field clears the receipt.
                if (state.status === "rejected" || (state.status === "finished" && !value.trim())) {
                  reset();
                }
              }}
              aria-invalid={inputError ? true : undefined}
              aria-describedby={shownError ? `${hintId} ${errorId}` : hintId}
            />
          )}
          <button type="submit" className={styles.primary} data-sample={mode === "sample" || undefined} disabled={running}>
            {running ? (mode === "sample" ? "Replaying…" : "Tracing…") : "Trace"}
          </button>
        </div>
        <p id={hintId} className={styles.hint}>
          {mode === "live" ? (
            <>
              An X or Reddit post, or an image link. Or{" "}
              <button type="button" className={`${styles.textButton} ${styles.inline}`} onClick={() => fileRef.current?.click()}>
                choose an image
              </button>{" "}
              or drop one here, up to 4&nbsp;MB.
            </>
          ) : (
            "This deployment replays sample subnet data, so pasting is off. Start from an example below."
          )}
        </p>
        <input
          ref={fileRef}
          type="file"
          accept={ACCEPTED_IMAGE_TYPES.join(",")}
          className="visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => chooseFile(event.target.files?.[0])}
        />
        {shownError ? (
          <p id={errorId} className={styles.error} role="alert">
            {shownError}
          </p>
        ) : null}
      </form>

      {hasReceipt ? (
        // With a receipt on the page, the other runnable examples stay one tap away as a single quiet line.
        others.length > 0 ? (
          <p className={styles.also}>
            Also try:{" "}
            {others.map((chip, i) => (
              <span key={chip.id}>
                {i > 0 ? ", " : null}
                <button type="button" className={`${styles.textButton} ${styles.inline}`} disabled={running} onClick={() => runChip(chip.id)}>
                  {chip.label}
                </button>
              </span>
            ))}
          </p>
        ) : null
      ) : (
        <section className={styles.examples} aria-labelledby={`${ids}-examples`}>
          <h2 id={`${ids}-examples`} className={styles.label}>
            Examples
          </h2>
          <ul className={styles.chips}>
            {chips.map((chip) => (
              <li key={chip.id}>
                <button
                  type="button"
                  className={styles.chip}
                  data-runnable={chip.runnable || undefined}
                  disabled={!chip.runnable || running}
                  title={chip.runnable ? chip.note : `${chip.note} (${lockText(chip) ?? "not available here"})`}
                  onClick={() => runChip(chip.id)}
                >
                  <span className={styles.chipLabel}>{chip.label}</span>
                  {chipCaption(chip) ? <span className={styles.chipNote}>{chipCaption(chip)}</span> : null}
                </button>
              </li>
            ))}
          </ul>
          <p className={styles.hint}>{examplesHint(chips, mode)}</p>
        </section>
      )}

      <Receipt state={state} uploadUrl={uploadUrl} />
    </>
  );
}
