/**
 * Turns the describe step's keyword sets into the searches that are sent. X search requires every word of a
 * plain query, and the first poster rarely used the words the viral caption did ("Gondy" for Gandhi, "War
 * Department" for Pentagon), so the exact sets alone miss originals. The broad forms keep the one term every
 * set shares and ask for any of the others.
 */

const TERMS_PER_GROUP = 3;

const clean = (term: string): string => term.replace(/["()]/g, " ").replace(/\s+/g, " ").trim();
const phrase = (term: string): string => (term.includes(" ") ? `"${term}"` : term);

/** Distinct terms, first spelling kept, in order of first appearance, with how many sets use each. */
function countTerms(sets: readonly (readonly string[])[]): { term: string; sets: number }[] {
  const seen = new Map<string, { term: string; sets: number }>();
  for (const set of sets) {
    const inSet = new Set<string>();
    for (const raw of set) {
      const term = clean(raw);
      const key = term.toLowerCase();
      if (!key || inSet.has(key)) continue;
      inSet.add(key);
      const hit = seen.get(key);
      if (hit) hit.sets += 1;
      else seen.set(key, { term, sets: 1 });
    }
  }
  return [...seen.values()];
}

/** The term most sets share (the earliest on a tie), then the rest in order of first appearance. */
function anchorAndRest(sets: readonly (readonly string[])[]): { anchor: string; rest: { term: string; sets: number }[] } | null {
  const terms = countTerms(sets);
  const anchor = terms.reduce<(typeof terms)[number] | null>((best, t) => (!best || t.sets > best.sets ? t : best), null);
  return anchor ? { anchor: anchor.term, rest: terms.filter((t) => t !== anchor) } : null;
}

/**
 * The X searches for one window, best first: the lead set as written, the shared term alone when it is a name of
 * several words (specific enough by itself), the broad forms, then the other sets.
 */
export function xQueries(sets: readonly (readonly string[])[]): string[] {
  const [lead, ...others] = sets.map((s) => s.join(" "));
  const split = anchorAndRest(sets);
  if (lead === undefined || !split) return [];
  const broad: string[] = split.anchor.includes(" ") ? [split.anchor] : [];
  for (let i = 0; i < split.rest.length; i += TERMS_PER_GROUP) {
    const group = split.rest.slice(i, i + TERMS_PER_GROUP).map((t) => phrase(t.term));
    broad.push(group.length === 1 ? `${split.anchor} ${group[0]}` : `${split.anchor} (${group.join(" OR ")})`);
  }
  return [...new Set([lead, ...broad, ...others])];
}

/**
 * The words for Data Universe, as few as still name the subject: its miners send nothing at all for a search
 * that matches nothing, so a narrow search does not come back empty, it never comes back. A name of several
 * words is specific enough alone; a single word gets the next most shared term beside it.
 */
export function broadTerms(sets: readonly (readonly string[])[]): string[] {
  const split = anchorAndRest(sets);
  if (!split) return [];
  const next = split.rest.reduce<(typeof split.rest)[number] | null>((best, t) => (!best || t.sets > best.sets ? t : best), null);
  return split.anchor.includes(" ") || !next ? [split.anchor] : [split.anchor, next.term];
}
