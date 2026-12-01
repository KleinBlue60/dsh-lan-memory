export interface UnifiedDiffLine {
  type: 'ctx' | 'add' | 'del' | 'hunk';
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface FileDiffEntry {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  additions: number;
  deletions: number;
  truncated?: boolean;
  lines: UnifiedDiffLine[];
}

export interface RevisionDiffResult {
  baseRevision: string | null;
  targetRevision: string;
  summary: {
    added: number;
    modified: number;
    deleted: number;
    unchanged: number;
  };
  files: FileDiffEntry[];
}

const MAX_LCS_CELLS = 250_000;
const MAX_DIFF_LINES_PER_FILE = 400;

/**
 * Computes a clean unified line-level diff with 3 lines of surrounding context.
 * Uses exact LCS DP for typical Markdown/skill files and falls back cleanly to
 * trimmed prefix/suffix hunking for extra-large files so memory stays strictly bounded.
 */
export function computeUnifiedLineDiff(
  oldText: string,
  newText: string,
  contextLines = 3
): { additions: number; deletions: number; truncated: boolean; lines: UnifiedDiffLine[] } {
  const a = oldText === '' ? [] : oldText.replace(/\r\n/g, '\n').split('\n');
  const b = newText === '' ? [] : newText.replace(/\r\n/g, '\n').split('\n');

  // Trim identical prefix & suffix first to minimize DP table size
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  const rawOps: Array<{ type: 'ctx' | 'add' | 'del'; oldLine?: number; newLine?: number; text: string }> = [];

  for (let i = 0; i < prefix; i++) {
    rawOps.push({ type: 'ctx', oldLine: i + 1, newLine: i + 1, text: a[i] });
  }

  if (midA.length * midB.length <= MAX_LCS_CELLS) {
    const m = midA.length;
    const n = midB.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * stride + j];
          const right = dp[i * stride + (j + 1)];
          dp[i * stride + j] = down >= right ? down : right;
        }
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        rawOps.push({
          type: 'ctx',
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: midA[i],
        });
        i++;
        j++;
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
        rawOps.push({ type: 'del', oldLine: prefix + i + 1, text: midA[i] });
        i++;
      } else {
        rawOps.push({ type: 'add', newLine: prefix + j + 1, text: midB[j] });
        j++;
      }
    }
    while (i < m) {
      rawOps.push({ type: 'del', oldLine: prefix + i + 1, text: midA[i] });
      i++;
    }
    while (j < n) {
      rawOps.push({ type: 'add', newLine: prefix + j + 1, text: midB[j] });
      j++;
    }
  } else {
    // Bounded fallback for very large files
    for (let i = 0; i < midA.length; i++) {
      rawOps.push({ type: 'del', oldLine: prefix + i + 1, text: midA[i] });
    }
    for (let j = 0; j < midB.length; j++) {
      rawOps.push({ type: 'add', newLine: prefix + j + 1, text: midB[j] });
    }
  }

  for (let k = 0; k < suffix; k++) {
    const oldIdx = a.length - suffix + k;
    const newIdx = b.length - suffix + k;
    rawOps.push({
      type: 'ctx',
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
      text: a[oldIdx],
    });
  }

  let additions = 0;
  let deletions = 0;
  const changedIndices: number[] = [];
  for (let idx = 0; idx < rawOps.length; idx++) {
    if (rawOps[idx].type === 'add') {
      additions++;
      changedIndices.push(idx);
    } else if (rawOps[idx].type === 'del') {
      deletions++;
      changedIndices.push(idx);
    }
  }

  if (changedIndices.length === 0) {
    return { additions: 0, deletions: 0, truncated: false, lines: [] };
  }

  // Build compact hunks with surrounding context lines
  const ranges: Array<[number, number]> = [];
  for (const ci of changedIndices) {
    const start = Math.max(0, ci - contextLines);
    const end = Math.min(rawOps.length - 1, ci + contextLines);
    if (ranges.length > 0 && start <= ranges[ranges.length - 1][1] + 1) {
      ranges[ranges.length - 1][1] = Math.max(ranges[ranges.length - 1][1], end);
    } else {
      ranges.push([start, end]);
    }
  }

  const lines: UnifiedDiffLine[] = [];
  let truncated = false;
  for (const [start, end] of ranges) {
    const first = rawOps[start];
    const oldStart = first.oldLine ?? 1;
    const newStart = first.newLine ?? 1;
    if (lines.length >= MAX_DIFF_LINES_PER_FILE) {
      truncated = true;
      break;
    }
    lines.push({
      type: 'hunk',
      text: `@@ -${oldStart} +${newStart} @@`,
    });
    for (let idx = start; idx <= end; idx++) {
      if (lines.length >= MAX_DIFF_LINES_PER_FILE) {
        truncated = true;
        break;
      }
      lines.push(rawOps[idx]);
    }
    if (truncated) break;
  }

  return { additions, deletions, truncated, lines };
}
