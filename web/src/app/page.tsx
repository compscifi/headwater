import { chips } from "@/data/chips";
import { PIPELINE_CONNECTED } from "@/lib/pipeline-status";

import styles from "./page.module.css";
import { TraceDesk } from "./trace-desk";

export default function Home() {
  return (
    <main className={styles.page}>
      <header className={styles.masthead}>
        <h1 className={styles.wordmark}>Headwater</h1>
        <p className={styles.tagline}>Trace anything upstream.</p>
      </header>
      <TraceDesk chips={chips} pipelineConnected={PIPELINE_CONNECTED} />
    </main>
  );
}
