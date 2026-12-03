import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadIterations, parseIterationMarkdown } from "../src/iterations.mjs";

const KNOWN_IDS = new Set([
  "bb-ikhd",
  "bb-7x9",
  "bb-s66o",
  "bb-0q8w",
  "bb-jo3i",
  "bb-cgy4",
  "bb-683j",
  "bb-80qc",
  "bb-ev5s",
  "bb-9k22",
  "bb-wcot",
  "bb-xnx5",
  "bb-ascp",
  "bb-ww68",
  "bb-1nii",
  "bb-jtz4",
  "bb-227s",
  "bb-rquv",
  "bb-cifv",
  "bb-a8on",
  "bb-5miy",
]);

test("parseIterationMarkdown extracts waves from Mermaid subgraphs without subgraph-title or prose false positives", () => {
  const md = `# Iteration Plan — \`bb-cifv\`: Wave 0.5 Post-Mortem Fast-Pass & Core Guard Hardening III

Locked: \`2026-12-03\` | Base: \`main\` (\`c6e4d38\`) | Epic: \`bb-cifv\`

## Iteration Snapshot

| Field | Value |
|---|---|
| Tranche / Slug | \`wave05-d2b-fastpass-and-core-guard-hardening-iii\` (*notes*) |

## WHAT Is In (Scope, Items & Exit Criteria)

| # | Item | Type / Effort / Safety | Role in Tranche | DoR / Blockers |
|---|---|---|---|---|
| 1 | \`bb-0q8w\` — \`bb-a8on\` post-mortem | task | Wave 0.5 | \`bb-5miy\` superseded |

\`\`\`mermaid
flowchart LR
  subgraph W0["Wave 0: Operator Parallel"]
    OPS1["bb-ikhd: Legacy Render cleanup"]
    OPS2["bb-7x9: 10DLC, BAAs, HIPAA gate"]
    OPS3["bb-s66o: Chiropractic go-live"]
  end

  subgraph W05["Wave 0.5: Fast-Pass PR ($0)"]
    FP["bb-0q8w + bb-jo3i + bb-cgy4\\nbb-683j + bb-80qc + bb-ev5s + bb-9k22\\n+ bb-wcot (billing fail-fast)"]
  end

  subgraph W1["Wave 1: bb-cifv Partial Recorder ($0)"]
    XNX["bb-xnx5 (P2, M, internal)\\neval:record --only-missing"]
  end

  subgraph W2A["Wave 2a: G4 Consent Matcher"]
    ASCP["bb-ascp (P2, S, hot)\\nRefuse 'by' false-accept"]
    WW68["bb-ww68 (P2, S, flagged)\\nAllow 'questions' padding"]
    NII["bb-1nii (P2, M, hot)\\nClass-matched restatement"]
  end

  subgraph W2B["Wave 2b: G2/G3 Guards & Config"]
    JTZ4["bb-jtz4 (P2, S, hot)\\nG2 negated symptoms"]
    B227["bb-227s (P2, S, flagged)\\nG3 turn-budget over-replace"]
    RQUV["bb-rquv (P2, S, flagged)\\ncancellation_window_hours"]
  end

  REC{"Freeze & 1x Operator Recording Window"}
  VG{"/validate-epic bb-cifv\\n0/0 known_failures"}
  XNX --> ASCP
\`\`\`
`;

  const parsed = parseIterationMarkdown(md, {
    filename: "2026-12-03-core-guard-hardening-iii.md",
    filePath: "reports/iterations/2026-12-03-core-guard-hardening-iii.md",
    fileUri: "file:///repo/reports/iterations/2026-12-03-core-guard-hardening-iii.md",
    knownBeads: KNOWN_IDS,
  });

  assert.equal(parsed.id, "2026-12-03-core-guard-hardening-iii");
  assert.equal(parsed.date, "2026-12-03");
  assert.equal(parsed.epicId, "bb-cifv");
  assert.equal(parsed.slug, "wave05-d2b-fastpass-and-core-guard-hardening-iii");
  assert.equal(
    parsed.title,
    "bb-cifv: Wave 0.5 Post-Mortem Fast-Pass & Core Guard Hardening III",
  );
  assert.equal(parsed.waves.length, 5);
  assert.deepEqual(
    parsed.waves.map((w) => [w.shortLabel, w.beadIds.length]),
    [
      ["W0", 3],
      ["W0.5", 8],
      ["W1", 1],
      ["W2a", 3],
      ["W2b", 3],
    ],
  );
  assert.equal(parsed.beadIds.length, 18);
  assert.ok(!parsed.beadIds.includes("bb-cifv"));
  assert.ok(!parsed.beadIds.includes("bb-a8on"));
  assert.ok(!parsed.beadIds.includes("bb-5miy"));
});

test("parseIterationMarkdown falls back to WHAT Is In table when no Mermaid block is present", () => {
  const md = `# Iteration Plan — Table Only

Locked: \`2026-12-01\`

## WHAT Is In (Scope, Items & Exit Criteria)

| # | Item | Type / Effort / Safety | Role in Tranche | DoR / Blockers |
|---|---|---|---|---|
| 1 | \`bb-ikhd\`, \`bb-7x9\` — \`bb-a8on\` ops | task | Wave 0: parallel ops | Ready |
| 2 | \`bb-xnx5\` — recorder | task | Wave 1: core harness | Supersedes \`bb-5miy\` |
`;

  const parsed = parseIterationMarkdown(md, {
    filename: "2026-12-01-table-only.md",
    knownBeads: KNOWN_IDS,
  });

  assert.equal(parsed.waves.length, 2);
  assert.deepEqual(parsed.waves[0], {
    key: "0",
    shortLabel: "W0",
    label: "Wave 0",
    beadIds: ["bb-ikhd", "bb-7x9"],
  });
  assert.deepEqual(parsed.waves[1], {
    key: "1",
    shortLabel: "W1",
    label: "Wave 1",
    beadIds: ["bb-xnx5"],
  });
  assert.ok(!parsed.beadIds.includes("bb-a8on"));
  assert.ok(!parsed.beadIds.includes("bb-5miy"));
});

test("parseIterationMarkdown prefers YAML frontmatter waves when present", () => {
  const md = `---
title: Custom Frontmatter Tranche
date: 2026-12-03
epic: bb-cifv
waves:
  - key: "0"
    shortLabel: "W0"
    label: "Wave 0: Custom"
    beads: [bb-ikhd, bb-7x9]
  - key: "1"
    label: "Wave 1: Core"
    beads:
      - bb-xnx5
---

# Ignored H1

\`\`\`mermaid
flowchart LR
  subgraph W9["Wave 9: Ignored"]
    A["bb-s66o"]
  end
\`\`\`
`;

  const parsed = parseIterationMarkdown(md, {
    filename: "2026-12-03-fm.md",
    knownBeads: KNOWN_IDS,
  });

  assert.equal(parsed.title, "Custom Frontmatter Tranche");
  assert.equal(parsed.waves.length, 2);
  assert.deepEqual(parsed.beadIds, ["bb-ikhd", "bb-7x9", "bb-xnx5"]);
});

test("loadIterations computes live wave roll-ups and sorts active tranches before completed", () => {
  const dir = mkdtempSync(join(tmpdir(), "beads-board-iter-"));
  try {
    mkdirSync(join(dir, "reports/iterations"), { recursive: true });
    writeFileSync(
      join(dir, "reports/iterations/2026-12-01-done.md"),
      `# Done Tranche\n\n\`\`\`mermaid\nflowchart LR\n  subgraph W1["Wave 1: Finish"]\n    A["bb-a1"]\n  end\n\`\`\`\n`,
    );
    writeFileSync(
      join(dir, "reports/iterations/2026-12-03-active.md"),
      `# Active Tranche\n\n\`\`\`mermaid\nflowchart LR\n  subgraph W0["Wave 0: Ops"]\n    A["bb-b1"]\n  end\n  subgraph W1["Wave 1: Code"]\n    B["bb-b2"]\n    C["bb-b3"]\n  end\n\`\`\`\n`,
    );

    const normalized = [
      { id: "bb-a1", status: "closed", delivered: false, waits: [] },
      { id: "bb-b1", status: "closed", delivered: false, waits: [] },
      { id: "bb-b2", status: "in_progress", delivered: true, waits: [] },
      { id: "bb-b3", status: "in_progress", delivered: false, waits: [] },
    ];

    const plans = loadIterations(dir, normalized);
    assert.equal(plans.length, 2);
    assert.equal(plans[0].id, "2026-12-03-active");
    assert.equal(plans[0].isComplete, false);
    assert.equal(plans[0].total, 3);
    assert.equal(plans[0].closed, 1);
    assert.equal(plans[0].delivered, 1);
    assert.equal(plans[0].wip, 1);
    assert.equal(plans[1].id, "2026-12-01-done");
    assert.equal(plans[1].isComplete, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
