"use client";

import { useId, useRef, useState, type DragEvent, type FormEvent } from "react";

import type { Chip } from "@/data/chips";
import { ACCEPTED_IMAGE_TYPES, parseLink, parseUpload } from "@/lib/trace-input";

import { Receipt } from "./receipt";
import styles from "./trace-desk.module.css";
import { useTrace } from "./use-trace";

function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function TraceDesk({
  chips,
  pipelineConnected,
}: {
  chips: Chip[];
  pipelineConnected: boolean;
}) {
  const ids = useId();
  const linkId = `${ids}-link`;
  const hintId = `${ids}-hint`;
  const errorId = `${ids}-error`;
  const fileRef = useRef<HTMLInputElement>(null);

  const [link, setLink] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const { state, start } = useTrace();

  const running = state.status === "running";
  const shownError = inputError ?? (state.status === "rejected" ? state.message : null);
  const anyPlaceholder = chips.some((chip) => chip.placeholder);

  function chooseFile(next: File | undefined) {
    if (!next) return;
    const parsed = parseUpload(next);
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
      void start({ file });
      return;
    }
    const parsed = parseLink(link);
    if (!parsed.ok) {
      setInputError(parsed.error);
      return;
    }
    setInputError(null);
    void start({ link });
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
        <label htmlFor={file ? undefined : linkId} className={styles.label}>
          Post link or image
        </label>
        <div className={styles.field}>
          {file ? (
            <p className={styles.fileToken}>
              <span className={styles.fileName}>{file.name}</span>
              <span className={styles.fileSize}>{formatBytes(file.size)}</span>
              <button type="button" className={styles.textButton} onClick={clearFile}>
                Remove
              </button>
            </p>
          ) : (
            <input
              id={linkId}
              className={styles.input}
              type="url"
              inputMode="url"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="https://x.com/…/status/…"
              value={link}
              onChange={(event) => {
                setLink(event.target.value);
                if (inputError) setInputError(null);
              }}
              aria-invalid={shownError ? true : undefined}
              aria-describedby={shownError ? `${hintId} ${errorId}` : hintId}
            />
          )}
          <button type="submit" className={styles.primary} disabled={running}>
            {running ? "Tracing…" : "Trace"}
          </button>
        </div>
        <p id={hintId} className={styles.hint}>
          An X or Reddit post, or a link to an image. Or{" "}
          <button type="button" className={styles.textButton} onClick={() => fileRef.current?.click()}>
            choose an image
          </button>{" "}
          or drop one here, up to 4 MB.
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

      {chips.length > 0 ? (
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
                  disabled={chip.placeholder || running}
                  onClick={() => {
                    if (chip.placeholder) return;
                    clearFile();
                    setLink(chip.link);
                    setInputError(null);
                    void start({ link: chip.link });
                  }}
                >
                  {chip.label}
                </button>
              </li>
            ))}
          </ul>
          {anyPlaceholder ? (
            <p className={styles.hint}>
              Examples coming. Each will be a public case with a documented origin.
            </p>
          ) : null}
        </section>
      ) : null}

      <Receipt state={state} pipelineConnected={pipelineConnected} />
    </>
  );
}
