// solve.js -- a fast, exact drop-in for makefun-diff 1.0.0.
//
// run(input) takes { old, new }, two texts, and returns makefun-diff's
// patch of them as one string.
//
// The rule, as specified: a text is cut into lines after every "\n" (the
// only separator; "\r" stays part of its line), and a last line without a
// trailing "\n" is a line too. Two lines are equal only when they hold the
// same code units, newline or its absence included. The edit script keeps
// the common prefix of lines, then the common suffix of the lines left;
// between them runs Myers's greedy search from the first lines, keeping
// on each diagonal the path reaching furthest into the old text and, when
// a deletion and an insertion reach the same point, the deletion's path,
// never moving past either text's end, pruning no edge diagonal, and
// following every run of equal lines as far as it goes; the first path to
// reach both ends is the script.
//
// Speed shape: every distinct line is interned once to a small integer id,
// so the whole search compares ints; the Myers trace is kept in flat
// Int32Array slices, one per D, and the patch is built in one array join.
// No state is kept between calls: each case is answered alone.

const NEWLINE = 10;

// Cut a text into lines. Each line keeps its trailing "\n" when it has
// one; the final line may have none. "" has no lines.
function splitLines(text) {
  const out = [];
  let start = 0;
  const len = text.length;
  for (let i = 0; i < len; i++) {
    if (text.charCodeAt(i) === NEWLINE) {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < len) out.push(text.slice(start));
  return out;
}

// Map each line to a dense integer id, sharing one map for both texts so
// equal lines get equal ids. ids is filled with the line ids.
function toIds(lines, ids, map) {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let id = map.get(line);
    if (id === undefined) {
      id = map.size;
      map.set(line, id);
    }
    ids[i] = id;
  }
}

// Myers's greedy search over the middle slices a[0..n) and b[0..m),
// returning the edit script as a flat array: a leading keeps count (the
// round-0 snake), then alternating move and keeps counts, where a move is
// 1 (delete one old line) or 2 (insert one new line). The pairs are built
// by backtracking the trace.
function myersScript(a, b, n, m) {
  const max = n + m;
  const off = max;
  const v = new Int32Array(2 * max + 1);
  const trace = new Array(max + 1);
  let foundD = -1;
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      const ki = k + off;
      let x;
      if (k === -d) {
        x = v[ki + 1]; // insertion only: from diagonal k + 1
      } else if (k === d) {
        x = v[ki - 1] + 1; // deletion only: from diagonal k - 1
      } else if (v[ki - 1] + 1 >= v[ki + 1]) {
        x = v[ki - 1] + 1; // deletion reaches at least as far: deletion wins ties
      } else {
        x = v[ki + 1]; // insertion reaches further
      }
      let y = x - k;
      // Follow the snake: every run of equal lines, as far as it goes.
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[ki] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    trace[d] = v.slice(off - d, off + d + 1);
    if (foundD >= 0) break;
  }
  // Backtrack from (n, m). Segments are collected in reverse.
  const rev = [];
  let x = n;
  let y = m;
  for (let d = foundD; d >= 1; d--) {
    const prev = trace[d - 1];
    const poff = d - 1;
    const k = x - y;
    let prevK;
    let isDel;
    if (k === -d) {
      prevK = k + 1;
      isDel = false;
    } else if (k === d) {
      prevK = k - 1;
      isDel = true;
    } else if (prev[k - 1 + poff] + 1 >= prev[k + 1 + poff]) {
      prevK = k - 1;
      isDel = true;
    } else {
      prevK = k + 1;
      isDel = false;
    }
    const px = prev[prevK + poff];
    const py = px - prevK;
    let qx;
    let qy;
    if (isDel) {
      qx = px + 1;
      qy = py;
    } else {
      qx = px;
      qy = py + 1;
    }
    rev.push(x - qx, isDel ? 1 : 2);
    x = px;
    y = py;
  }
  // The round-0 snake from (0, 0) to (x, y) is all keeps, and it comes
  // first. Each backtracked segment contributes its move first and then
  // its snake keeps, in forward order.
  const script = [x];
  for (let i = rev.length - 2; i >= 0; i -= 2) {
    script.push(rev[i + 1], rev[i]);
  }
  return script;
}

// Render the patch for the full op list.
//
// ops holds, in order, one entry per line position: [kind, lineIndex],
// kind 0 = kept, 1 = deleted, 2 = inserted; lineIndex is the old line
// index for kept/deleted ops and the new line index for inserted ops.
// (Positions are derived by walking the list, since reordering a run's
// deletions before its insertions must not stale them.) Change runs are
// maximal runs of non-kept ops; each run lists its deletions before its
// insertions; up to 3 kept lines show before and after each run; two runs
// at most 6 kept lines apart share one hunk.
function renderPatch(oldLines, newLines, ops, deleted, inserted) {
  const totalOld = oldLines.length;
  const totalNew = newLines.length;
  // Find the change runs: [start, end) indexes into ops.
  const runs = [];
  let i = 0;
  const nOps = ops.length;
  while (i < nOps) {
    if (ops[i][0] === 0) {
      i++;
      continue;
    }
    const start = i;
    while (i < nOps && ops[i][0] !== 0) i++;
    runs.push([start, i]);
  }
  // Merge runs at most 6 kept lines apart into hunk groups.
  const groups = [];
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r];
    if (groups.length > 0) {
      const g = groups[groups.length - 1];
      const gap = run[0] - g[1];
      if (gap <= 6) {
        g[1] = run[1];
        continue;
      }
    }
    groups.push([run[0], run[1]]);
  }
  const parts = [];
  parts.push(
    "makefun-diff/1 old=" + totalOld + " new=" + totalNew +
    " hunks=" + groups.length + " deleted=" + deleted +
    " inserted=" + inserted + "\n"
  );
  // Old/new line indexes consumed before each op, by walking the list.
  const startA = new Array(nOps);
  const startB = new Array(nOps);
  {
    let a = 0;
    let b = 0;
    for (let j = 0; j < nOps; j++) {
      startA[j] = a;
      startB[j] = b;
      if (ops[j][0] !== 2) a++;
      if (ops[j][0] !== 1) b++;
    }
  }
  for (let g = 0; g < groups.length; g++) {
    const gStart = groups[g][0];
    const gEnd = groups[g][1];
    const hStart = Math.max(0, gStart - 3);
    let hEnd = gEnd;
    // Up to 3 kept lines after the group, stopping at the next group.
    let after = 0;
    while (hEnd < nOps && after < 3 && ops[hEnd][0] === 0) {
      hEnd++;
      after++;
    }
    const os = startA[hStart] + 1;
    const ns = startB[hStart] + 1;
    let ol = 0;
    let nl = 0;
    for (let j = hStart; j < hEnd; j++) {
      if (ops[j][0] !== 2) ol++;
      if (ops[j][0] !== 1) nl++;
    }
    parts.push("@ " + os + " " + ol + " " + ns + " " + nl + "\n");
    for (let j = hStart; j < hEnd; j++) {
      const op = ops[j];
      if (op[0] === 2) {
        emitLine(parts, "+", newLines[op[1]]);
      } else {
        emitLine(parts, op[0] === 0 ? "=" : "-", oldLines[op[1]]);
      }
    }
  }
  return parts.join("");
}

// Emit one covered line: the prefix and the line itself (which carries
// its "\n" when it has one). A line that ends its text with no newline
// is written with one and followed by a line "%".
function emitLine(parts, prefix, line) {
  parts.push(prefix, line);
  if (line.charCodeAt(line.length - 1) !== NEWLINE) {
    parts.push("\n%\n");
  }
}

export function run(input) {
  const oldLines = splitLines(input.old);
  const newLines = splitLines(input.new);
  const totalOld = oldLines.length;
  const totalNew = newLines.length;
  const map = new Map();
  const aIds = new Int32Array(totalOld);
  const bIds = new Int32Array(totalNew);
  toIds(oldLines, aIds, map);
  toIds(newLines, bIds, map);
  // Common prefix of lines is kept.
  let prefix = 0;
  while (
    prefix < totalOld &&
    prefix < totalNew &&
    aIds[prefix] === bIds[prefix]
  ) {
    prefix++;
  }
  // Common suffix of the lines left is kept.
  let suffix = 0;
  while (
    suffix < totalOld - prefix &&
    suffix < totalNew - prefix &&
    aIds[totalOld - 1 - suffix] === bIds[totalNew - 1 - suffix]
  ) {
    suffix++;
  }
  const n = totalOld - prefix - suffix;
  const m = totalNew - prefix - suffix;
  // Full op list: [kind, lineIndex] per line position.
  const ops = [];
  for (let i = 0; i < prefix; i++) ops.push([0, i]);
  let deleted = 0;
  let inserted = 0;
  if (n > 0 || m > 0) {
    const script = myersScript(
      aIds.subarray(prefix, prefix + n),
      bIds.subarray(prefix, prefix + m),
      n,
      m
    );
    let aPos = prefix;
    let bPos = prefix;
    let s = 0;
    const pushKeeps = (count) => {
      for (let k = 0; k < count; k++) {
        ops.push([0, aPos]);
        aPos++;
        bPos++;
      }
    };
    pushKeeps(script[s++]);
    while (s < script.length) {
      const move = script[s++];
      if (move === 1) {
        ops.push([1, aPos]);
        aPos++;
        deleted++;
      } else if (move === 2) {
        ops.push([2, bPos]);
        bPos++;
        inserted++;
      }
      pushKeeps(script[s++]);
    }
    // Deletions before insertions inside each change run: the script's
    // run already orders moves, but a run's deletions and insertions
    // must list deletions first. Reorder within each run.
    reorderRuns(ops, prefix, ops.length);
  }
  for (let i = totalOld - suffix; i < totalOld; i++) {
    ops.push([0, i]);
  }
  return renderPatch(oldLines, newLines, ops, deleted, inserted);
}

// Within each maximal run of non-kept ops between lo (inclusive) and hi
// (exclusive), list all deletions (old order kept) before all insertions
// (new order kept). Kept lines are untouched.
function reorderRuns(ops, lo, hi) {
  let i = lo;
  while (i < hi) {
    if (ops[i][0] === 0) {
      i++;
      continue;
    }
    const start = i;
    while (i < hi && ops[i][0] !== 0) i++;
    const dels = [];
    const inss = [];
    for (let j = start; j < i; j++) {
      if (ops[j][0] === 1) dels.push(ops[j]);
      else inss.push(ops[j]);
    }
    let w = start;
    for (let j = 0; j < dels.length; j++) ops[w++] = dels[j];
    for (let j = 0; j < inss.length; j++) ops[w++] = inss[j];
  }
}
