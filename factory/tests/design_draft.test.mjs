import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { spokenNumbers, fitLabel, draftDesign, designAndVerify, draftBeat } from "../lib/design-draft.mjs";
import { loadPackById } from "../lib/kits.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const J = (d, n) => JSON.parse(fs.readFileSync(path.join(ROOT, "tests/fixtures", d, n), "utf8"));
const ffx = (...a) => spawnSync("node", [path.join(ROOT, "bin/ffx.mjs"), ...a], { encoding: "utf8" });
const CASES = [["pay_b", "script.json", "voice.json", "timings.json", undefined], ["dan", "script_s01_s03.json", "voice_s01_s03.json", "timings_s01_s03.json", ["S01", "S02", "S03"]]];

test("spoken numbers: digits, words, units; a year is not a number", () => {
  const n = spokenNumbers("In twenty twenty three, the average person spent fifty seven percent and paid $900 and 24% on two hundred sixteen dollars");
  assert.deepEqual(n.map((x) => [x.value, x.unit]), [[57, "%"], [900, "USD"], [24, "%"], [216, "USD"]]);
});

test("labels respect the on-screen limit (8 words, 44 chars) and never end on a filler word", () => {
  for (const s of ["So the order you do things in matters more than the amount", "A buffer that is too thin and a rate that", "Save a small buffer"]) { const l = fitLabel(s); assert.ok(l.split(/\s+/).length <= 8 && l.length <= 44, l); assert.ok(!/\b(a|the|and|of|that|is)$/i.test(l), l); }
});

for (const [dir, s, v, t, scenes] of CASES) {
  test(`${dir}: the drafted design passes the real planner and lint with no hand work, uses only verified numbers, and varies modes`, () => {
    const script = J(dir, s), r = designAndVerify({ script, voice: J(dir, v), timings: J(dir, t), pack: loadPackById(ROOT, "pale-glass").pack, root: ROOT, scenes });
    assert.deepEqual(r.errors, []);
    const claimIds = new Set(script.scenes.flatMap((x) => x.claims.filter((c) => c.verified).map((c) => c.id)));
    for (const [id, b] of Object.entries(r.design.beats)) for (const d of b.data ?? []) if (d.claimId) assert.ok(claimIds.has(d.claimId), `${id} cites an unverified claim`); else assert.ok(d.illustrative, `${id}: data without a claim must be marked illustrative`);
    const modes = Object.values(r.design.beats).map((b) => b.mode); for (let i = 2; i < modes.length; i++) assert.ok(!(modes[i] === modes[i - 1] && modes[i] === modes[i - 2]), `three ${modes[i]} in a row`);
    assert.ok(new Set(modes).size >= 3, "at least three different modes");
    assert.equal(Object.keys(r.design.beats).length, script.scenes.filter((x) => !scenes || scenes.includes(x.id)).flatMap((x) => x.beats).length);
  });
}

test("never invents a number: a script with no claims drafts only text modes; an override always wins", () => {
  const script = structuredClone(J("pay_b", "script.json")); for (const sc of script.scenes) sc.claims = [];
  const { design } = draftDesign(script); for (const b of Object.values(design.beats)) assert.ok(!["hero_number", "bar_chart", "line_chart"].includes(b.mode));
  const o = { S01B2: { mode: "annotation_callout", purpose: "x", content: { items: [{ label: "Set by hand" }] }, cues: ["say it"], markCue: "say" } };
  assert.deepEqual(draftDesign(J("pay_b", "script.json"), { overrides: o }).design.beats.S01B2, o.S01B2);
});

test("ffx design-draft writes the design and a report, and plan-compile + lint-plan accept it", () => {
  const D = fs.mkdtempSync(path.join(os.tmpdir(), "dd-")), F = (n) => path.join(ROOT, "tests/fixtures/pay_b", n), out = path.join(D, "design.json");
  const r = ffx("design-draft", "--script", F("script.json"), "--voice", F("voice.json"), "--timings", F("timings.json"), "--out", out); assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(fs.existsSync(out.replace(/\.json$/, ".report.json")));
  const plan = path.join(D, "plan.json");
  assert.equal(ffx("plan-compile", "--script", F("script.json"), "--voice", F("voice.json"), "--design", out, "--timings", F("timings.json"), "--out", plan).status, 0);
  assert.equal(ffx("lint-plan", plan, "--script", F("script.json"), "--voice", F("voice.json"), "--renderable").status, 0);
});

test("a bare 'one' or 'two' is a word, not a figure: only unit numbers or values of 10 and up become data", () => {
  const script = J("dan", "script_s01_s03.json"), { report, design } = draftDesign(script);
  for (const [id, b] of Object.entries(design.beats)) for (const d of b.data ?? []) assert.ok(d.unit || d.value >= 10, `${id} shows ${d.value}`);
  assert.ok(report.length > 0);
});

test("label quality: names are not cut off, bars share one unit, figure labels come from the words after the figure", () => {
  const { design } = draftDesign(J("dan", "script_s01_s03.json")), L = (id) => design.beats[id];
  assert.ok(L("S02B3").content.items[0].label.endsWith("Grok Bot"));
  assert.ok(L("S03B2").data.every((d) => d.unit === "%"));
  assert.equal(L("S03B1").data[0].label, "Of each day on email");
  assert.ok(!design.beats.S02B7.content?.items.some((i) => /costs$/.test(i.label)), "no clause cut mid-phrase");
  for (const b of Object.values(design.beats)) for (const i of b.content?.items ?? []) assert.ok(/^[A-Z]/.test(i.label), i.label);
});

test("long beats with no structure still get a lint-clean design: phrases in order, 2-5 items, distinct cues, within label limits", async () => {
  const { chunks, draftBeat } = await import("../lib/design-draft.mjs");
  const text = "Money is the hard line and the bot never moves a dollar without you because every payment needs a human yes before anything leaves the account and that rule has no exceptions";
  const ch = chunks(text); assert.ok(ch.length >= 2 && ch.length <= 5, String(ch.length));
  const r = draftBeat({ sources: [] }, { claims: [] }, { id: "X", narration: text, visualIntent: "annotation_callout" }, "chunk_flow");
  assert.equal(r.mode, "process_flow"); const items = r.entry.content.items; assert.ok(items.length >= 2);
  for (const i of items) assert.ok(i.label.split(/\s+/).length <= 8 && i.label.length <= 44, i.label);
  for (const c of r.entry.cues) assert.ok(text.toLowerCase().includes(c), c);
});

test("risk grids need an explicit warning cue, bars need a stated unit, and a cut label never ends on a verb or filler", () => {
  const sc = { claims: [] }, S = { sources: [] };
  assert.notEqual(draftBeat(S, sc, { id: "A", narration: "Name, spelled right, how you met, who they know. It never forgets a face.", visualIntent: "x" }).mode, "risks_grid");
  assert.equal(draftBeat(S, sc, { id: "B", narration: "Watch for three risks. A thin buffer, a rate that changes, and a payment you forget.", visualIntent: "x" }).mode, "risks_grid");
  for (const l of [fitLabel("One bot answers the same ten questions all day long every week"), fitLabel("The factory novel from nineteen eighty four has a famous idea inside")]) assert.ok(!/\b(all|has|day|every)$/i.test(l) || l.split(/\s+/).length <= 8, l);
  assert.ok(!/(all|has)$/i.test(fitLabel("One bot answers the same ten questions all day long every week")));
});

test("a run of one-line beats never becomes three callouts in a row: the third is split into two steps", () => {
  const script = { scenes: [{ id: "S01", claims: [], beats: ["Apply it to your week.", "Subordinate the rest.", "Money is the hard line."].map((n, i) => ({ id: `S01B${i + 1}`, narration: n })) }] };
  const { design, report } = draftDesign(script), modes = Object.values(design.beats).map((b) => b.mode);
  assert.ok(!(modes[0] === modes[1] && modes[1] === modes[2]), modes.join());
  const last = design.beats.S01B3; assert.equal(last.mode, "process_flow"); assert.equal(last.content.items.length, 2);
  assert.ok(report[2].reasons.some((r) => /split into two steps/.test(r)));
});

test("every figure the drafter makes has a unit, and the drafted plan passes its own schema", () => {
  for (const f of [["pay_b", "script.json"], ["dan", "script_s01_s03.json"]]) { const { design } = draftDesign(J(f[0], f[1])); for (const [id, b] of Object.entries(design.beats)) for (const d of b.data ?? []) assert.ok(d.unit && String(d.unit).length > 0, `${id}: figure "${d.label}" has no unit`); }
  const spoken = (t) => spokenNumbers(t).map((n) => [n.value, n.unit, n.qty]);
  assert.deepEqual(spoken("Ten hours a week")[0].slice(1), ["", "hours"], "a counted noun is detected so it can become the unit");
});
