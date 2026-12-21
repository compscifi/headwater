import { SPRING_R, SPRING_X, springGeometry } from "@/lib/spring";

import styles from "./home-legend.module.css";

/** Drawn at 48 px, as the receipt crops it on a phone; one fixed seed, so the legend's spring never changes. */
const SPRING = springGeometry("how to read a receipt");
const SCALE = 48 / 64;

function Reach({ kind }: { kind: "solid" | "open" }) {
  return (
    <span className={styles.reach} data-kind={kind} aria-hidden="true">
      <svg>
        <line x1="12" x2="12" y1="0" y2="100%" />
      </svg>
    </span>
  );
}

function Spring() {
  return (
    // The circle's centre sits on the line, level with the caption's first line.
    <span className={styles.spring} style={{ top: `${10 - SPRING.cy * SCALE}px` }} aria-hidden="true">
      <svg viewBox="0 0 64 64">
        {SPRING.contours.map((d, i) => (
          <path key={i} className={styles.contour} data-last={i === SPRING.contours.length - 1 || undefined} d={d} vectorEffect="non-scaling-stroke" />
        ))}
        <path className={styles.stream} d={SPRING.stream} vectorEffect="non-scaling-stroke" />
        <circle className={styles.circle} cx={SPRING_X} cy={SPRING.cy} r={SPRING_R} vectorEffect="non-scaling-stroke" />
      </svg>
    </span>
  );
}

/** A miniature receipt line on the idle home: what each mark means, before the first trace. */
export function HomeLegend({ className }: { className?: string }) {
  return (
    <section className={`${styles.legend} ${className ?? ""}`} aria-labelledby="home-legend-title">
      <h2 id="home-legend-title" className={styles.title}>
        How to read a receipt
      </h2>
      <ol className={styles.line}>
        <li data-stop="spring">
          <Reach kind="solid" />
          <Spring />
          <b>The spring:</b> the earliest copy found
        </li>
        <li data-stop="confirmed">
          <Reach kind="solid" />
          <span className={styles.dot} aria-hidden="true" />
          <b>Solid:</b> the same image, matched by our own pixel check
        </li>
        <li data-stop="checking">
          <Reach kind="open" />
          <span className={styles.dot} aria-hidden="true" />
          <b>Dash-dot:</b> found by search, still being checked
        </li>
        <li data-stop="traced">
          <span className={styles.dot} aria-hidden="true" />
          The post you traced
        </li>
      </ol>
      <p className={styles.raw}>
        <span className={styles.arrow} aria-hidden="true">
          ↗
        </span>
        <span className="visually-hidden">The arrow</span> opens the raw subnet call
      </p>
    </section>
  );
}
