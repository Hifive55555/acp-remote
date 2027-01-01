// Commit graph lane layout for the read-only Git view (Beta13 experiment).
// Commits arrive in topological order (children before parents); lanes are
// computed from the structured parent hashes instead of parsing ASCII graphs.
import type { GitCommit } from "./types.ts";

export const GIT_LANE_COLOR_COUNT = 6;

export type GitGraphRow = {
  commit: GitCommit;
  /** Zero-based lane containing this commit's node. */
  lane: number;
  /** Palette index for the commit's own lane segment. */
  color: number;
  /** Number of lanes needed to draw this row (including padding lanes). */
  laneCount: number;
  /** Expected commit hash in each lane entering the row from above. */
  before: (string | null)[];
  /** Expected commit hash in each lane leaving the row toward the next row. */
  after: (string | null)[];
  /** Palette index for each lane after the row. */
  afterColors: number[];
  /** Lanes each parent edge exits into (one entry per parent). */
  parentLanes: number[];
  isMerge: boolean;
};

type ActiveLane = { hash: string; color: number } | null;

/**
 * Compute lane positions, incoming/outgoing lane occupancy and parent edges
 * for a list of commits in topological order. The result of a prefix is
 * stable when more pages are appended, so "Load more" can recompute the
 * layout for the combined list safely.
 */
export function layoutGitGraph(commits: GitCommit[]): GitGraphRow[] {
  const rows: GitGraphRow[] = [];
  let active: ActiveLane[] = [];
  let nextColor = 0;

  for (const commit of commits) {
    const before = active.map((lane) => lane?.hash ?? null);
    const matches: number[] = [];
    for (let index = 0; index < active.length; index += 1) {
      if (active[index]?.hash === commit.hash) matches.push(index);
    }

    let lane: number;
    let color: number;
    if (matches.length > 0) {
      lane = matches[0];
      color = active[lane]?.color ?? 0;
      for (const index of matches) active[index] = null;
    } else {
      const free = active.findIndex((item) => item === null);
      lane = free === -1 ? active.length : free;
      if (lane >= active.length) active.push(null);
      color = nextColor % GIT_LANE_COLOR_COUNT;
      nextColor += 1;
    }

    const parentLanes: number[] = [];
    for (let parentIndex = 0; parentIndex < commit.parents.length; parentIndex += 1) {
      const parentHash = commit.parents[parentIndex];
      let target = active.findIndex((item) => item?.hash === parentHash);
      if (target === -1) {
        if (parentIndex === 0) {
          target = lane;
          if (target >= active.length) active.push(null);
        } else {
          target = active.findIndex((item) => item === null);
          if (target === -1) {
            target = active.length;
            active.push(null);
          }
        }
        const parentColor =
          parentIndex === 0 ? color : nextColor % GIT_LANE_COLOR_COUNT;
        if (parentIndex !== 0) nextColor += 1;
        active[target] = { hash: parentHash, color: parentColor };
      }
      parentLanes.push(target);
    }

    while (active.length > 0 && active[active.length - 1] === null) active.pop();
    const after = active.map((item) => item?.hash ?? null);
    const afterColors = active.map((item, index) =>
      item ? item.color : index % GIT_LANE_COLOR_COUNT,
    );
    rows.push({
      commit,
      lane,
      color,
      laneCount: Math.max(before.length, after.length, lane + 1),
      before,
      after,
      afterColors,
      parentLanes,
      isMerge: commit.parents.length > 1,
    });
  }

  return rows;
}
