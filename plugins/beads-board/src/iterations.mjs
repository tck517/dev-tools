import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const parseCache = new Map();

const BEAD_ID_RE = /\b([a-z][a-z0-9]{0,7}-[a-z0-9]+(?:\.[a-z0-9]+)*)\b/gi;

function buildKnownBeadMap(knownBeads) {
  const byLower = new Map();
  if (!knownBeads) return byLower;
  if (knownBeads instanceof Map) {
    for (const [id, val] of knownBeads.entries()) {
      if (typeof id === "string" && id) {
        byLower.set(id.toLowerCase(), { id, bead: val });
      }
    }
    return byLower;
  }
  if (knownBeads instanceof Set) {
    for (const id of knownBeads) {
      if (typeof id === "string" && id) {
        byLower.set(id.toLowerCase(), { id, bead: null });
      }
    }
    return byLower;
  }
  if (Array.isArray(knownBeads)) {
    for (const item of knownBeads) {
      if (typeof item === "string" && item) {
        byLower.set(item.toLowerCase(), { id: item, bead: null });
      } else if (item && typeof item.id === "string" && item.id) {
        byLower.set(item.id.toLowerCase(), { id: item.id, bead: item });
      }
    }
  }
  return byLower;
}

function extractKnownIds(text, knownMap) {
  if (!text) return [];
  const found = [];
  const seen = new Set();
  BEAD_ID_RE.lastIndex = 0;
  let m;
  while ((m = BEAD_ID_RE.exec(text)) !== null) {
    const entry = knownMap.get(m[1].toLowerCase());
    if (entry && !seen.has(entry.id)) {
      seen.add(entry.id);
      found.push(entry.id);
    }
  }
  return found;
}

function normalizeWaveMeta(rawLabel, rawId = "") {
  const label = (rawLabel || rawId || "").trim();
  const m = /\bWave\s+([0-9]+(?:\.[0-9]+)?[a-z]?)\b/i.exec(label);
  if (m) {
    const token = m[1];
    return {
      key: token.toLowerCase(),
      shortLabel: `W${token}`,
      label,
    };
  }
  const idClean = (rawId || label)
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return {
    key: idClean.toLowerCase() || "wave",
    shortLabel: idClean || "Wave",
    label: label || idClean || "Wave",
  };
}

function stripFrontmatterQuotes(val) {
  const t = val.trim();
  if (
    (t.startsWith('"') && t.endsWith('"')) ||
    (t.startsWith("'") && t.endsWith("'"))
  ) {
    return t.slice(1, -1);
  }
  return t;
}

function parseFrontmatter(content) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!m) return { body: content, fm: null };
  const raw = m[1];
  const body = content.slice(m[0].length);
  const fm = { waves: [] };
  let inWaves = false;
  let currentWave = null;
  let inBeadsList = false;

  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const topKv = /^([A-Za-z0-9_-]+):(?:\s+(.*))?$/.exec(line);
    if (topKv) {
      inBeadsList = false;
      const k = topKv[1];
      const v = (topKv[2] || "").trim();
      if (k === "waves") {
        inWaves = true;
        currentWave = null;
      } else {
        inWaves = false;
        currentWave = null;
        if (v) fm[k] = stripFrontmatterQuotes(v);
      }
      continue;
    }
    if (!inWaves) continue;

    const itemStart = /^\s+-\s*(.*)$/.exec(line);
    if (itemStart) {
      const rest = itemStart[1].trim();
      if (inBeadsList && !rest.includes(":")) {
        currentWave?.beads.push(stripFrontmatterQuotes(rest));
        continue;
      }
      inBeadsList = false;
      currentWave = { key: "", label: "", shortLabel: "", beads: [] };
      fm.waves.push(currentWave);
      if (rest) {
        const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(rest);
        if (kv) assignWaveFmField(currentWave, kv[1], kv[2]);
      }
      continue;
    }

    if (currentWave) {
      const subKv = /^\s+([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
      if (subKv) {
        inBeadsList = subKv[1] === "beads" && !subKv[2].trim();
        if (!inBeadsList) assignWaveFmField(currentWave, subKv[1], subKv[2]);
      }
    }
  }

  return { body, fm };
}

function assignWaveFmField(wave, key, rawVal) {
  const val = rawVal.trim();
  if (key === "beads") {
    const inner = val.startsWith("[") && val.endsWith("]") ? val.slice(1, -1) : val;
    for (const part of inner.split(",")) {
      const clean = stripFrontmatterQuotes(part);
      if (clean) wave.beads.push(clean);
    }
    return;
  }
  if (key === "key" || key === "label" || key === "shortLabel") {
    wave[key] = stripFrontmatterQuotes(val);
  }
}

function stripEdgeAnnotations(line) {
  // Remove edge labels like `-. "label" .->` or `-- "label" -->` or `|label|`,
  // and turn literal Mermaid `\n` escapes into spaces so adjacent IDs have word boundaries.
  return line
    .replace(/\\n/g, " ")
    .replace(/-\.\s*"[^"]*"\s*\.->/g, " ")
    .replace(/--\s*"[^"]*"\s*-->/g, " ")
    .replace(/\|[^|]*\|/g, " ");
}

function parseMermaidWaves(body, knownMap) {
  const waves = [];
  const mermaidRe = /```mermaid[^\n]*\r?\n([\s\S]*?)```/gi;
  let blockMatch;

  while ((blockMatch = mermaidRe.exec(body)) !== null) {
    const block = blockMatch[1];
    let current = null;

    for (const rawLine of block.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("%%")) continue;

      const sgMatch =
        /^subgraph\s+([A-Za-z0-9_.-]+)\s*\["([^"]+)"\]\s*$/.exec(line) ||
        /^subgraph\s+([A-Za-z0-9_.-]+)\s*\[([^\]]+)\]\s*$/.exec(line) ||
        /^subgraph\s+"([^"]+)"\s*$/.exec(line) ||
        /^subgraph\s+(.+)$/.exec(line);

      if (sgMatch) {
        const sgId = sgMatch[2] ? sgMatch[1] : "";
        const sgLabel = (sgMatch[2] ?? sgMatch[1]).trim();
        const meta = normalizeWaveMeta(sgLabel, sgId);
        current = {
          ...meta,
          beadIds: [],
          _seen: new Set(),
        };
        continue;
      }

      if (line === "end" && current) {
        if (current.beadIds.length > 0) {
          waves.push({
            key: current.key,
            shortLabel: current.shortLabel,
            label: current.label,
            beadIds: current.beadIds,
          });
        }
        current = null;
        continue;
      }

      if (!current) continue;
      if (/^(?:direction|style|classDef|class|linkStyle|click)\b/i.test(line)) {
        continue;
      }

      const cleaned = stripEdgeAnnotations(line);
      // Only inspect node definitions inside the subgraph (e.g. NODE["..."] / NODE("..."))
      // or bare bead IDs used directly as node identifiers.
      const nodeLabelParts = [];
      const nodeRe = /[A-Za-z0-9_.-]+\s*(?:\["([^"]*)"\]|\["?([^"\]]*)"?\]|\("([^"]*)"\)|\(([^)]*)\)|\{([^}]*)\})/g;
      let nm;
      while ((nm = nodeRe.exec(cleaned)) !== null) {
        nodeLabelParts.push(nm[1] ?? nm[2] ?? nm[3] ?? nm[4] ?? nm[5] ?? "");
      }
      const targetText = nodeLabelParts.length > 0 ? nodeLabelParts.join(" ") : cleaned;
      for (const id of extractKnownIds(targetText, knownMap)) {
        if (!current._seen.has(id)) {
          current._seen.add(id);
          current.beadIds.push(id);
        }
      }
    }
  }

  return waves;
}

function parseWhatIsInTableWaves(body, knownMap) {
  const secMatch = /^##\s+WHAT\s+Is\s+In\b[^\n]*\r?\n([\s\S]*?)(?=^##\s+|(?![\s\S]))/im.exec(
    body,
  );
  if (!secMatch) return [];

  const waveMap = new Map();
  const waveOrder = [];

  for (const rawLine of secMatch[1].split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("|")) continue;
    const cols = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cols.length < 4) continue;
    // Skip header and separator rows
    if (/^[-:\s]+$/.test(cols[0]) || /^#$/.test(cols[0])) continue;

    const itemCol = cols[1];
    const idPortion = itemCol.split(/\s+[—–-]\s+/)[0];
    const ids = extractKnownIds(idPortion, knownMap);
    if (ids.length === 0) continue;

    const roleCol = cols[3];
    const waveMatch = /\bWave\s+([0-9]+(?:\.[0-9]+)?[a-z]?)\b/i.exec(roleCol);
    const meta = waveMatch
      ? normalizeWaveMeta(`Wave ${waveMatch[1]}`)
      : { key: "tranche", shortLabel: "Tranche", label: "Tranche Items" };

    let bucket = waveMap.get(meta.key);
    if (!bucket) {
      bucket = { ...meta, beadIds: [], _seen: new Set() };
      waveMap.set(meta.key, bucket);
      waveOrder.push(bucket);
    }
    for (const id of ids) {
      if (!bucket._seen.has(id)) {
        bucket._seen.add(id);
        bucket.beadIds.push(id);
      }
    }
  }

  return waveOrder.map(({ key, shortLabel, label, beadIds }) => ({
    key,
    shortLabel,
    label,
    beadIds,
  }));
}

function cleanTitle(rawTitle) {
  return rawTitle
    .trim()
    .replace(/^Iteration\s+Plan\s*[—–:-]\s*/i, "")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

export function parseIterationMarkdown(
  content,
  { filename = "", filePath = "", fileUri = "", knownBeads = null } = {},
) {
  const knownMap = buildKnownBeadMap(knownBeads);
  const { body, fm } = parseFrontmatter(content || "");

  const id = filename ? filename.replace(/\.md$/i, "") : "iteration";
  const fileDateMatch = /^(\d{4}-\d{2}-\d{2})\b/.exec(filename);
  const lockedMatch = /\bLocked:\s*`?(\d{4}-\d{2}-\d{2})`?/i.exec(body);
  const date =
    (typeof fm?.date === "string" && fm.date) ||
    lockedMatch?.[1] ||
    fileDateMatch?.[1] ||
    "";

  const h1Match = /^#\s+(.+)$/m.exec(body);
  const title =
    (typeof fm?.title === "string" && fm.title) ||
    (h1Match ? cleanTitle(h1Match[1]) : id);

  const slugMatch = /\|\s*Tranche\s*\/\s*Slug\s*\|\s*`([^`]+)`/i.exec(body);
  const slug =
    (typeof fm?.slug === "string" && fm.slug) ||
    (typeof fm?.tranche === "string" && fm.tranche) ||
    slugMatch?.[1] ||
    id;

  const epicHeaderMatch = /\bEpic:\s*`([A-Za-z0-9._-]+)`/i.exec(body);
  let epicId =
    (typeof fm?.epic === "string" && fm.epic) || epicHeaderMatch?.[1] || null;
  if (epicId && knownMap.size > 0) {
    epicId = knownMap.get(epicId.toLowerCase())?.id ?? null;
  }

  let waves = [];
  if (fm?.waves?.length) {
    waves = fm.waves
      .map((w) => {
        const meta = normalizeWaveMeta(w.label || w.shortLabel || w.key, w.key);
        const beadIds = [];
        const seen = new Set();
        for (const rawId of w.beads || []) {
          for (const resolvedId of extractKnownIds(rawId, knownMap)) {
            if (!seen.has(resolvedId)) {
              seen.add(resolvedId);
              beadIds.push(resolvedId);
            }
          }
        }
        return {
          key: (w.key || meta.key).toLowerCase(),
          shortLabel: w.shortLabel || meta.shortLabel,
          label: w.label || meta.label,
          beadIds,
        };
      })
      .filter((w) => w.beadIds.length > 0);
  }

  if (waves.length === 0) {
    waves = parseMermaidWaves(body, knownMap);
  }
  if (waves.length === 0) {
    waves = parseWhatIsInTableWaves(body, knownMap);
  }

  // Deduplicate bead IDs across waves (keep first wave assignment)
  const seenPlanBeads = new Set();
  const dedupedWaves = [];
  for (const w of waves) {
    const beadIds = [];
    for (const bid of w.beadIds) {
      if (!seenPlanBeads.has(bid)) {
        seenPlanBeads.add(bid);
        beadIds.push(bid);
      }
    }
    if (beadIds.length > 0) {
      dedupedWaves.push({ ...w, beadIds });
    }
  }

  const beadIds = [...seenPlanBeads];
  return {
    id,
    title,
    slug,
    date,
    epicId,
    filePath,
    fileUri,
    beadIds,
    waves: dedupedWaves,
  };
}

function summarizeWaveCounts(beadIds, byId) {
  let closed = 0;
  let wip = 0;
  let delivered = 0;
  let open = 0;
  let blocked = 0;
  let deferred = 0;

  for (const id of beadIds) {
    const b = byId.get(id);
    if (!b) continue;
    if (b.status === "closed") {
      closed++;
    } else if (b.status === "deferred") {
      deferred++;
    } else if (b.status === "in_progress") {
      if (b.delivered) delivered++;
      else wip++;
    } else if (b.status === "blocked" || (b.waits && b.waits.length > 0)) {
      blocked++;
    } else {
      open++;
    }
  }

  return {
    total: beadIds.length,
    closed,
    wip,
    delivered,
    open,
    blocked,
    deferred,
  };
}

export function loadIterations(projectPath, normalizedBeads) {
  const abs = resolve(projectPath);
  const iterDir = join(abs, "reports/iterations");
  if (!existsSync(iterDir)) return [];

  let entries;
  try {
    entries = readdirSync(iterDir).filter((f) => f.endsWith(".md")).sort();
  } catch {
    return [];
  }
  if (entries.length === 0) return [];

  const byId = new Map();
  for (const b of normalizedBeads || []) {
    if (b?.id) byId.set(b.id, b);
  }

  const plans = [];
  for (const filename of entries) {
    const fullPath = join(iterDir, filename);
    let st;
    try {
      st = statSync(fullPath);
      if (!st.isFile()) continue;
    } catch {
      continue;
    }

    const cacheKey = `${fullPath}::${byId.size}`;
    const cached = parseCache.get(cacheKey);
    let parsed;
    if (
      cached &&
      cached.mtimeMs === st.mtimeMs &&
      cached.size === st.size
    ) {
      parsed = cached.parsed;
    } else {
      let content;
      try {
        content = readFileSync(fullPath, "utf8");
      } catch {
        continue;
      }
      parsed = parseIterationMarkdown(content, {
        filename,
        filePath: `reports/iterations/${filename}`,
        fileUri: `file://${fullPath}`,
        knownBeads: byId,
      });
      parseCache.set(cacheKey, {
        mtimeMs: st.mtimeMs,
        size: st.size,
        parsed,
      });
    }

    if (parsed.beadIds.length === 0) continue;

    const waves = parsed.waves.map((w) => ({
      ...w,
      ...summarizeWaveCounts(w.beadIds, byId),
    }));
    const totals = summarizeWaveCounts(parsed.beadIds, byId);
    const activeTotal = totals.total - totals.deferred;

    plans.push({
      ...parsed,
      waves,
      ...totals,
      isComplete:
        totals.total > 0 &&
        (totals.closed === totals.total ||
          (activeTotal > 0 && totals.closed === activeTotal)),
    });
  }

  plans.sort((a, b) => {
    if (a.isComplete !== b.isComplete) return a.isComplete ? 1 : -1;
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });

  return plans;
}
