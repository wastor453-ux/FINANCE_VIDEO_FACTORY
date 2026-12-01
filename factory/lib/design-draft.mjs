// Design drafter: script + verified claims -> a beat design file (the input of `ffx plan-compile`), with no hand work.
// Rules (docs/BEAT_DESIGN.md): numbers only from verified claims (never invented), on-screen words come from the narration, one mode per beat chosen from
// what the narrator says (steps, risks, to-dos, numbers, compare, one idea), no three of a mode in a row. `designAndVerify` then compiles and lints the draft
// with the real planner and downgrades any beat that fails to the always-safe callout, so the result always passes. Each beat reports its confidence.
import fs from "node:fs";
import { validate } from "./schema.mjs";
import path from "node:path";
import { compilePlan } from "./planner.mjs";
import { lintPlanV2 } from "./plan-v2.mjs";

const STOP = new Set("a an the of to in on at for and or but so that this these those is are was were be been it its it's you your we our they their with as by from into than then also just only very really still even more most some any each every one".split(" "));
const VERBS = new Set("might may can could would should will costs cost charges charge pays pay paying average averages gets get makes make takes take say says said spent spend spends lose loses earn earns grows grow is are was were has have had".split(" "));
const ORD = ["first", "second", "third", "fourth", "fifth"], NEXT = ["then", "next", "finally", "lastly", "after that"];
const NUM1 = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const QTY = /^(hours?|days?|weeks?|months?|years?|minutes?|seconds?|people|users|employees|workers|times|items?|steps?|bots?|messages?|emails?)$/;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const tok = (w) => w.toLowerCase().replace(/[^a-z0-9$%'’.,-]/g, "").replace(/[.,]+$/g, "");
const bare = (w) => w.toLowerCase().replace(/[^a-z0-9']/g, "");

/** Spoken numbers with positions: [{ value, from, to (token indexes, inclusive), words, unit }] over whitespace tokens of the text. */
export function spokenNumbers(text) {
  const toks = text.split(/\s+/).filter(Boolean), out = []; let i = 0;
  while (i < toks.length) {
    const t = tok(toks[i]), digit = /^\$?\d[\d,]*(\.\d+)?%?$/.test(t);
    if (digit) { const v = Number(t.replace(/[$,%]/g, "")); let unit = t.startsWith("$") ? "USD" : t.endsWith("%") ? "%" : "", to = i; const nx = bare(toks[i + 1] ?? ""); if (!unit && (nx === "percent")) { unit = "%"; to = i + 1; } else if (!unit && /^dollars?$/.test(nx)) { unit = "USD"; to = i + 1; } out.push({ value: v, from: i, to, words: [bare(toks[i])], unit, qty: unit ? "" : QTY.test(nx) ? nx : "" }); i = to + 1; continue; }
    const b = bare(toks[i]); if (b in NUM1 || b in TENS) {
      let j = i, cur = 0, any = false; const words = [];
      while (j < toks.length) { const w = bare(toks[j]); if (w in NUM1) { cur += NUM1[w]; any = true; } else if (w in TENS) { cur += TENS[w]; any = true; } else if (w === "hundred" && any) cur = (cur || 1) * 100; else if (w === "and" && any && (bare(toks[j + 1] ?? "") in NUM1 || bare(toks[j + 1] ?? "") in TENS)) { j++; continue; } else break; words.push(w); j++; if (/[.,;:!?]$/.test(toks[j - 1])) break; }
      if ((words[0] === "twenty" || words[0] === "nineteen") && words.length >= 2 && (words[1] in TENS || (NUM1[words[1]] >= 10))) { i = j; continue; } // "twenty twenty three" is a year, not a number
      let to = j - 1, unit = ""; const nx = bare(toks[j] ?? ""); if (nx === "percent") { unit = "%"; to = j; } else if (/^dollars?$/.test(nx)) { unit = "USD"; to = j; }
      out.push({ value: cur, from: i, to, words, unit, qty: unit ? "" : QTY.test(nx) ? nx : "" }); i = to + 1; continue;
    }
    i++;
  }
  return out;
}

const sentences = (t) => t.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/).filter(Boolean);
const clauses = (s) => s.split(/\s*[,;:]\s*(?:and\s+|then\s+|so\s+|but\s+)?|\s+(?:and then|but)\s+/i).map((x) => x.trim()).filter(Boolean);

/** Shorten to the on-screen limit (8 words, 44 chars) on a word boundary, never ending on a filler word. */
export function fitLabel(s) {
  let w = s.replace(/[.!?]+$/g, "").replace(/^[,;:\s]+/, "").split(/\s+/).filter(Boolean);
  while (w.length > 8 && /^(the|a|an|so|and|but|then|that's|it's)$/i.test(w[0])) w.shift();   // keep the end of the sentence (names, results) when something must go
  const cut = w.length > 8 || w.join(" ").length > 44; if (w.length > 8) w = w.slice(0, 8);
  while (w.join(" ").length > 44 && w.length > 1) w.pop();
  const TAIL = new Set(["all", "every", "each", "any", "both", "most", "many", "much", "have", "has", "had", "is", "are", "was", "were", "be", "can", "could", "will", "would", "not"]);
  while (w.length > 1 && (STOP.has(bare(w[w.length - 1])) || (cut && TAIL.has(bare(w[w.length - 1]))))) w.pop();
  return w.join(" ").replace(/[,;:]+$/, "");
}
const OPENER = /^(first|second|third|then|next|finally|so|and|but|now|also|and then)\b,?\s+/i;
const firstWords = (label, n = 2) => label.split(/\s+/).slice(0, n).map(bare).filter(Boolean).join(" ");
const content = (arr) => arr.map(bare).filter((w) => w && !STOP.has(w));

function claimNumbers(claim) {
  const res = []; const re = /(\$)?\s*(\d[\d,]*(?:\.\d+)?)\s*(%|percent)?/gi; let m;
  while ((m = re.exec(claim.text))) res.push({ value: Number(m[2].replace(/,/g, "")), unit: m[3] ? "%" : m[1] ? "USD" : "" });
  for (const n of spokenNumbers(claim.text.replace(/-/g, " "))) if (!/^\d/.test(n.words[0])) res.push({ value: n.value, unit: n.unit });  // claims written in words ("Sixty-four percent")
  return res;
}
function sourceOf(script, claim) { const s = script.sources?.find((x) => x.id === claim.sourceIds?.[0]); return { source: s?.title ?? "Source", asOf: String(claim.dataYear ?? s?.accessed?.slice(0, 4) ?? "") }; }
const LABEL_STOP = new Set([...VERBS, "say", "says", "think", "need", "needs", "get", "gets", "want", "wants", "feel", "feels", "report", "reports"]);
/** Label for a figure: the words right after it in the narration ("of each day on email", "a month") up to the first verb or clause end; else the claim text. */
function numberLabel(toks, n, claim, fallback) {
  const out = []; for (let i = n.to + 1; i < toks.length && out.length < 5; i++) { const w = bare(toks[i]); if (LABEL_STOP.has(w)) break; out.push(toks[i].replace(/[.,;:!?]+$/, "")); if (/[.,;:!?]$/.test(toks[i])) break; }
  const lab = out.join(" ").trim(); while (out.length && STOP.has(bare(out[out.length - 1])) && out.length > 1) out.pop();
  return out.length && content(out).length ? cap(out.join(" ")) : dataLabel(claim, fallback) || lab;
}
function dataLabel(claim, fallback) {
  let raw = claim.text.replace(/-/g, " "); for (const n of spokenNumbers(raw).reverse()) { const tk = raw.split(/\s+/); tk.splice(n.from, n.to - n.from + 1); raw = tk.join(" "); }
  const t = raw.replace(/\([^)]*\)/g, " ").replace(/^in this example,?\s*/i, "").replace(/\$?\d[\d,]*(\.\d+)?\s*(%|percent)?/g, " ");
  const w = content(t.split(/\s+/)).filter((x) => !VERBS.has(x)).slice(0, 3); return w.length ? cap(w.join(" ")) : cap(fallback);
}

/** Beat-level draft. Returns { entry, mode, confidence, reasons }. `force` = a mode to use instead (the repair loop uses "annotation_callout"). */
export function draftBeat(script, scene, beat, force) {
  const text = beat.narration, sents = sentences(text), toks = text.split(/\s+/).filter(Boolean), low = text.toLowerCase(), reasons = [];
  const intent = String(beat.visualIntent ?? "").toLowerCase(), claims = (scene.claims ?? []).filter((c) => c.verified);
  const nums = spokenNumbers(text), matched = [];
  for (const n of nums.filter((x) => x.unit || (x.qty && x.value >= 10))) {   // a figure needs a unit (%, $) or a counted noun (hours, people); a bare number has nothing to show beside it
    const hit = claims.find((c) => claimNumbers(c).some((cn) => cn.value === n.value)); if (hit && !matched.some((m) => m.n.value === n.value)) matched.push({ n, claim: hit, cn: claimNumbers(hit).find((cn) => cn.value === n.value) }); }
  const base = { purpose: fitPurpose(sents[0]) };

  const ordIdx = ORD.map((o) => toks.findIndex((t) => bare(t) === o)).filter((i) => i >= 0);
  const mode = force ?? (() => {
    if (ordIdx.length >= 2) return "process_flow";
    if (/\b(watch for|watch out|risks?|mistakes?|pitfalls?|red flags?|danger|warning signs?)\b/.test(low) && listItems(sents).length >= 2) return "risks_grid";
    if (/action|checklist|todo|to_do/.test(intent) || imperativeSentences(sents).length >= 2) return "action_checklist";
    if (intent.includes("callout") || intent.includes("annotation")) return "annotation_callout";
    if (!matched.length && sents.some((x) => { const c = clauses(x); return c.length >= 3 && new Set(c.map((y) => bare(y.split(/\s+/)[0]))).size < c.length; })) return "clause_flow";
    if (matched.length >= 2 && matched.length <= 6 && matched.some((m) => m.cn.unit || m.n.unit) && matched.every((m) => !m.n.qty) && matched.every((m) => !(m.cn.unit || m.n.unit) || (m.cn.unit || m.n.unit) === (matched.find((x) => x.cn.unit || x.n.unit).cn.unit || matched.find((x) => x.cn.unit || x.n.unit).n.unit))) return "bar_chart";
    if (matched.length >= 1) return "hero_number";
    if (/compare|versus|\bvs\b/.test(intent) || /\b(versus|compared with|instead of|rather than|whereas)\b/.test(low)) return "process_flow";
    return "annotation_callout";
  })();

  if (mode === "hero_number" && matched.length) {
    const m = matched.find((x) => x.cn.unit) ?? matched[0], { source, asOf } = sourceOf(script, m.claim);
    return { mode, confidence: "medium", reasons: ["number from a verified claim; label guessed from the claim text"], entry: { mode, ...base, cues: [m.n.words.slice(0, 2).join(" ")], data: [{ label: numberLabel(toks, m.n, m.claim, beat.id), value: m.n.value, unit: m.cn.unit || m.n.unit || m.n.qty || undefined, source, asOf, claimId: m.claim.id }].map(clean) } };
  }
  if (mode === "bar_chart" && matched.length >= 2) {
    const data = [], cues = [];
    for (const m of matched) {
      const { source, asOf } = sourceOf(script, m.claim), tail = toks.slice(m.n.to + 1, m.n.to + 3).map(bare);
      const clauseWords = clauseOf(toks, m.n.from);
      const before = content(clauseWords.slice(0, clauseWords.indexOf(toks[m.n.from]))).filter((w) => !VERBS.has(w)).slice(-2), after = content(tail).filter((w) => !VERBS.has(w));
      const rest = content(clauseWords.slice(clauseWords.indexOf(toks[m.n.to]) + 1)).filter((w) => !VERBS.has(w) && !["just", "only", "about", "around"].includes(w));
      const label = cap((rest.length ? rest[rest.length - 1] : before.join(" ")) || `Value ${data.length + 1}`);
      data.push(clean({ label, value: m.n.value, unit: m.cn.unit || m.n.unit || undefined, source, asOf, claimId: m.claim.id })); cues.push(m.n.words.slice(0, 2).join(" "));
    }
    const unit = data.find((d) => d.unit)?.unit; if (unit) for (const d of data) d.unit = unit;   // one unit across the bars ("nineteen percent ... fourteen ... thirty nine")
    return { mode, confidence: "low", reasons: ["bar labels are guessed from words around each number; review"], entry: { mode, ...base, cues, data } };
  }
  if (mode === "clause_flow") {
    const cl = whole(sents).slice(0, 5), items = cl.map((c) => ({ label: cap(c) })), cues = cl.map((c) => firstWords(c));
    if (items.length >= 2 && distinct(cues)) return { mode: "process_flow", confidence: "low", reasons: ["long beat shown as its clauses, in order; review"], entry: { mode: "process_flow", ...base, content: { items }, cues } };
  }
  if (mode === "chunk_flow" || mode === "chunk_list") {
    const ch = chunks(text).map((c) => fitLabel(c.replace(OPENER, ""))).filter((c) => c.split(/\s+/).length >= 2), cues = ch.map((c) => firstWords(c)), items = ch.map((c) => ({ label: cap(c) })), m = mode === "chunk_flow" ? "process_flow" : "action_checklist";
    if (items.length >= 2 && distinct(cues)) return { mode: m, confidence: "low", reasons: ["long beat split into phrases, in order; review"], entry: { mode: m, ...base, content: { items: items.slice(0, 5) }, cues: cues.slice(0, 5) } };
  }
  if (mode === "split_flow") {
    // last resort for a one-line beat that must not be a callout again: the sentence split in two at its verb (or middle), shown as two steps
    const w = (sents[0] ?? text).replace(/[.!?]+$/, "").split(/\s+/).filter(Boolean), VB = /^(is|are|was|were|gets|get|starts|start|has|have|needs|need|keeps|keep|stays|stay|says|means|works|work)$/i;
    let k = w.findIndex((x, i) => i >= 2 && i <= w.length - 2 && /,$/.test(x)); if (k >= 0) k += 1; else { k = w.findIndex((x, i) => i >= 1 && i <= w.length - 3 && VB.test(bare(x))); k = k >= 0 ? k + 1 : Math.ceil(w.length / 2); }
    const a = w.slice(0, k).join(" ").replace(/,$/, ""), b = w.slice(k).join(" ");
    if (w.length >= 4 && a.split(" ").length >= 2 && b.split(" ").length >= 2 && distinct([firstWords(a), firstWords(b)])) return { mode: "process_flow", confidence: "low", reasons: ["one short sentence split into two steps to keep the look varied; review"], entry: { mode: "process_flow", ...base, content: { items: [{ label: cap(a.split(" ").length <= 8 ? a : fitLabel(a)) }, { label: cap(b.split(" ").length <= 8 ? b : fitLabel(b)) }] }, cues: [firstWords(a), firstWords(b)] } };
  }
  if (mode === "clause_list") {
    const cl = whole(sents).slice(0, 5), items = cl.map((c) => ({ label: cap(c) })), cues = cl.map((c) => firstWords(c));
    if (items.length >= 2 && distinct(cues)) return { mode: "action_checklist", confidence: "low", reasons: ["long beat shown as ticked clauses, in order; review"], entry: { mode: "action_checklist", ...base, content: { items }, cues } };
  }
  if (mode === "process_flow") {
    let items = [], cues = [];
    if (ordIdx.length >= 2) {
      const cuts = [...ordIdx, toks.length];
      for (let k = 0; k < ordIdx.length; k++) { const seg = toks.slice(cuts[k] + 1, cuts[k + 1]).join(" ").replace(/^[,:\s]+/, ""); const lab = fitLabel(clauses(sentences(seg)[0] ?? seg)[0] ?? seg); if (lab) { items.push({ label: cap(lab) }); cues.push(bare(toks[cuts[k]])); } }
    } else {
      const parts = low.match(/\b(versus|compared with|instead of|rather than|whereas)\b/) ? text.split(/\s+(?:versus|compared with|instead of|rather than|whereas)\s+/i) : sents.length >= 2 ? sents.slice(0, 3) : clauses(text).slice(0, 3);
      for (const p of parts.slice(0, 5)) { const lab = fitLabel((clauses(p.replace(OPENER, ""))[0] ?? p).replace(OPENER, "")); if (lab && lab.split(/\s+/).length >= 2) { items.push({ label: cap(lab) }); cues.push(firstWords(lab)); } }
    }
    if (items.length >= 2 && distinct(cues)) return { mode, confidence: ordIdx.length >= 2 ? "high" : "medium", reasons: ordIdx.length >= 2 ? [] : ["steps taken from clauses; review order"], entry: { mode, ...base, content: { items }, cues } };
  }
  if (mode === "action_checklist") {
    const ss = imperativeSentences(sents).slice(0, 5), items = ss.map((s) => ({ label: cap(fitLabel(s.replace(/^(this week|today|now|next),?\s+/i, ""))) })), cues = items.map((i) => firstWords(i.label));
    if (items.length >= 2 && distinct(cues)) return { mode, confidence: "medium", reasons: [], entry: { mode, ...base, content: { items }, cues } };
  }
  if (mode === "risks_grid") {
    const li = listItems(sents).slice(0, 6), items = li.map((s) => ({ label: cap(fitLabel(s)), tone: /\b(never|avoid|don't|do not|stop|no)\b/i.test(s) ? "stop" : "watch" })), cues = items.map((i) => firstWords(i.label));
    if (items.length >= 2 && distinct(cues)) return { mode, confidence: "medium", reasons: [], entry: { mode, ...base, content: { items }, cues } };
  }
  // the always-safe fallback: one idea, highlighted phrase
  const emph = (beat.emphasis ?? []).find((e) => low.includes(e.toLowerCase()));
  const cand = sents.map((s) => ({ s, w: s.split(/\s+/).length })), pick = (emph && cand.find((c) => c.s.toLowerCase().includes(emph.toLowerCase()))) ?? (cand[0].w >= 3 && cand[0].w <= 8 ? cand[0] : cand.filter((c) => c.w >= 3 && c.w <= 8).sort((a, b) => a.w - b.w)[0]) ?? cand[0];
  const cl = pick.w <= 8 ? pick.s : (clauses(pick.s).find((c) => c.split(/\s+/).length >= 3) ?? pick.s), label = fitLabel(cl);
  const cw = label.split(/\s+/), mark = emph && label.toLowerCase().includes(emph.toLowerCase()) ? label.slice(label.toLowerCase().indexOf(emph.toLowerCase()), label.toLowerCase().indexOf(emph.toLowerCase()) + emph.length) : cw.slice(Math.max(0, cw.length - 2)).join(" ").replace(/[.,;:!?]$/, "");
  return { mode: "annotation_callout", confidence: pick.w <= 8 ? "medium" : "low", reasons: pick.w <= 8 ? [] : ["sentence cut to fit the label limit; review"], entry: { mode: "annotation_callout", ...base, content: { items: [{ label: cap(label), mark }] }, cues: [firstWords(label)], markCue: bare(mark.split(/\s+/)[0]) } };
}

/** Clause labels that fit whole (no cut mid-phrase); if fewer than two do, the cut ones are used too. */
function whole(sents) {
  const all = sents.flatMap((x) => clauses(x)).map((c) => c.replace(OPENER, "")).filter((c) => c.split(/\s+/).length >= 2), fits = all.filter((c) => c.replace(/[.!?]+$/, "").split(/\s+/).length <= 8 && c.length <= 44).map(fitLabel);
  return fits.length >= 2 ? fits : all.map(fitLabel);
}
/** Break a long narration into 2-5 phrases at sentence ends, commas and joining words, merging tiny pieces; used when a beat has no other structure. */
export function chunks(text) {
  const parts = text.replace(/\s+/g, " ").split(/(?<=[.!?,;:])\s+|\s+(?=(?:and|but|so|because|while|when|if|then|which|that|where)\b)/i).map((x) => x.trim()).filter(Boolean), out = [];
  for (const p of parts) { if (out.length && out[out.length - 1].split(/\s+/).length < 3) out[out.length - 1] += " " + p; else out.push(p); }
  while (out.length > 5) { let k = 0, m = 1e9; for (let i = 0; i < out.length - 1; i++) { const l = out[i].split(/\s+/).length + out[i + 1].split(/\s+/).length; if (l < m) { m = l; k = i; } } out.splice(k, 2, out[k] + " " + out[k + 1]); }
  if (out.length === 1) { const w = out[0].split(/\s+/), h = Math.ceil(w.length / 2); if (w.length >= 8) return [w.slice(0, h).join(" "), w.slice(h).join(" ")]; }
  return out;
}
function clean(o) { for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; }
const fitPurpose = (s) => (s ?? "").replace(/\s+/g, " ").slice(0, 90);
const distinct = (a) => new Set(a).size === a.length && a.every(Boolean);
function clauseOf(toks, idx) { let a = idx, b = idx; while (a > 0 && !/[,;.]$/.test(toks[a - 1])) a--; while (b < toks.length - 1 && !/[,;.]$/.test(toks[b])) b++; return toks.slice(a, b + 1); }
const IMPERATIVE = new Set("list set pick save pay start check open call ask compare write cancel build track review use try add move send choose find make keep put turn open stop cut take".split(" "));
function imperativeSentences(sents) { return sents.filter((s) => { const w = s.replace(/^(this week|today|now|next|then|first|second|third),?\s+/i, "").split(/\s+/); return IMPERATIVE.has(bare(w[0] ?? "")); }); }
function listItems(sents) { let best = []; for (const s of sents) { const parts = s.replace(/[.!?]+$/, "").split(/\s*,\s*(?:and\s+)?|\s+and\s+(?=an?\s|the\s)/i).map((x) => x.trim()).filter(Boolean); if (parts.length >= 2 && parts.length > best.length && parts.every((p) => p.split(/\s+/).length <= 12)) best = parts; } return best; }

/** Whole-script draft. `overrides` ({beatId: designEntry}) replaces a beat's entry as given (an agent or the owner can fix any single beat). */
export function draftDesign(script, { overrides = {}, run = "draft", forced = {} } = {}) {
  const beats = {}, report = []; const modes = [];
  for (const sc of script.scenes) for (const b of sc.beats) {
    let r = draftBeat(script, sc, b, forced[b.id]);
    const n = modes.length, rep = (m) => n >= 2 && modes[n - 1] === m && modes[n - 2] === m;
    if (rep(r.mode)) { const alts = r.mode === "process_flow" ? ["clause_list", "chunk_list", "annotation_callout"] : r.mode === "annotation_callout" ? ["clause_flow", "clause_list", "chunk_flow", "chunk_list", "split_flow"] : ["annotation_callout", "clause_flow", "split_flow"]; for (const alt of alts) { const r2 = draftBeat(script, sc, b, alt); if (!rep(r2.mode) && r2.mode !== r.mode) { r = r2; r.reasons = [...r.reasons, "third beat in a row of the same mode; changed for variety"]; break; } } }
    if (overrides[b.id]) { beats[b.id] = overrides[b.id]; report.push({ beat: b.id, mode: overrides[b.id].mode, confidence: "set", reasons: ["design entry supplied by override"] }); modes.push(overrides[b.id].mode); continue; }
    beats[b.id] = r.entry; modes.push(r.mode); report.push({ beat: b.id, mode: r.mode, confidence: r.confidence, reasons: r.reasons });
  }
  return { design: { schema_version: "1.0", run, beats }, report };
}

/** Draft, compile with the real planner, lint with the real lint; any beat named in an error is downgraded to a callout; repeat until clean (or give up and say which beats). */
export function designAndVerify({ script, voice, timings, pack, root, overrides = {}, run = "draft", maxRounds = 4, scenes }) {
  const rd = (p) => JSON.parse(fs.readFileSync(path.join(root, p), "utf8")), planSchema = rd("schemas/scene_plan_v2.schema.json"), recipes = rd("config/motion_recipes.json"), modes = rd("config/visual_modes.json"), comp = rd("config/components.json");
  const forced = {}; let last = null;
  for (let round = 0; round <= maxRounds; round++) {
    const { design, report } = draftDesign(script, { overrides, run, forced });
    let errs = [], plan = null, notes = [];
    try { ({ plan, notes } = compilePlan({ script, voice, timings, design, pack, recipes, scenes })); errs = lintPlanV2(plan, { recipes, modes, pack, voice, script, renderable: comp.modes, renderableTransitions: comp.transitions }).errors.filter((e) => !(scenes && /^plan length /.test(e)));
      // the plan must also pass its own schema (a figure with no unit passes lint but not the schema); name the beat so the repair loop can fix it
      for (const e of validate(planSchema, plan)) { const m = /scenes\[(\d+)\]\.beats\[(\d+)\]/.exec(e), id = m ? plan.scenes[+m[1]]?.beats[+m[2]]?.id : null; errs.push(`${id ?? "plan"}: schema ${e}`); } }
    catch (e) { errs = e.problems ?? [e.message]; }
    last = { design, report, plan, notes, errors: errs, rounds: round };
    if (!errs.length) return last;
    const bad = new Set(); for (const e of errs) { const m = /\b(S\d+B\d+)\b/.exec(e); if (m) bad.add(m[1]); }
    const CHAIN = ["annotation_callout", "clause_flow", "clause_list", "chunk_flow", "chunk_list", "split_flow"], fresh = [...bad].filter((id) => !overrides[id] && CHAIN.indexOf(forced[id] ?? "") < CHAIN.length - 1); if (!fresh.length) return last;
    for (const id of fresh) forced[id] = CHAIN[CHAIN.indexOf(forced[id] ?? "") + 1];
    last.downgraded = Object.keys(forced);
    // keep a trace for the report
    for (const id of fresh) { const rr = report.find((x) => x.beat === id); if (rr) rr.reasons.push(`failed lint as ${rr.mode}: ${errs.find((e) => e.includes(id))}`); }
    last.traceReport = report;
  }
  return last;
}
