import { Suspense } from "react";
import { connection } from "next/server";

import { publicChips } from "@/data/chips";
import { hasLiveKeys } from "@/server/plan";

import styles from "./page.module.css";
import { TraceDesk } from "./trace-desk";

/** Reads the environment per request: whether keys are set decides which examples can run. */
async function Desk() {
  await connection();
  const live = hasLiveKeys();
  return <TraceDesk chips={publicChips(live)} mode={live ? "live" : "sample"} />;
}

export default function Home() {
  return (
    <main className={styles.page}>
      <header className={styles.masthead}>
        <h1 className={styles.wordmark}>Headwater</h1>
        <p className={styles.tagline}>Trace anything upstream.</p>
      </header>
      <Suspense fallback={null}>
        <Desk />
      </Suspense>
    </main>
  );
}
