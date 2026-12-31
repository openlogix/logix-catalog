#!/usr/bin/env node
// Runs every Wizard's tests (wizards/<id>/tests.json) in Node, the way
// Logix Engine runs Wizards (docs/wizards.md): wizards/base.js, then the
// script, in a fresh sandbox, with the Wizard context the engine gives it, built here
// from the catalog's files (the fields that come from them; Logix Engine's
// own test runs these tests again with the context it builds itself).
//
//     node tools/test_wizards.mjs            run all tests, exit 1 on a failure
//     node tools/test_wizards.mjs --print    also print each test's output
//
// A test names a board, and may give the FPGA pins the engine reads from
// the FPGA's database (fpga_pins), another FPGA in place of the board's
// (fpga) and other resources (resources); then the parameters it sets
// (the rest come from wizard.json and the script's defaults(), as in the
// engine), and what it expects: results, text the output contains or
// lacks, its summary as describe() gives it, an error, or the Wizard
// unavailable.

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PRINT = process.argv.includes("--print");
// Wizards whose modules need no reset input: memories, which a reset can't
// clear, and the Reset Generator, the reset's source, whose input is a field.
const NO_RESET = ["ram", "rom", "reset_gen"];
// Results that a Wizard works out from other parameters when the number is
// Required or Port: the Multiplier's A, B and C then have a width of their own.
const FROM_OTHERS = { dsp: { a: ["product_bits", "latency", "blocks"], b: ["product_bits", "latency", "blocks"], c: ["product_bits"] } };
const read = (p) => JSON.parse(fs.readFileSync(path.join(ROOT, p), "utf8"));

// Every FPGA, by id, with its family (its file's name).
const fpgas = {};
for (const f of fs.readdirSync(path.join(ROOT, "fpgas")).filter((n) => n.endsWith(".json")).sort()) {
  const family = path.basename(f, ".json");
  for (const [id, e] of Object.entries(read(`fpgas/${f}`))) {
    if (id !== "$schema") fpgas[id] = { family, id, ...e };
  }
}

// The Wizard context the engine gives a Wizard's script
// (https://www.openlogix.org/schemas/logix-wizard-context-v1.json).
function context(test) {
  const board = read(`boards/${test.board}.json`);
  const fpgaId = test.fpga || board.fpga_id;
  const fpga = fpgas[fpgaId];
  if (!fpga) throw new Error(`unknown FPGA ${fpgaId}`);
  return {
    $schema: "https://www.openlogix.org/schemas/logix-wizard-context-v1.json",
    board: {
      id: test.board,
      name: board.name,
      fpga_id: fpgaId,
      variant: {},
      resources: test.resources || board.resources,
    },
    fpga,
    fpga_pins: test.fpga_pins || [],
  };
}

// The base of every Wizard, run before its script.
const BASE = fs.readFileSync(path.join(ROOT, "wizards/base.js"), "utf8");
// The names a script defines at its top level.
const names = (code) => [...code.matchAll(/^(?:function|var|let|const|class)\s+(\w+)/gm)].map((m) => m[1]);

function load(id, wizard) {
  const sandbox = Object.create(null);
  vm.createContext(sandbox);
  vm.runInContext(BASE, sandbox, { filename: "wizards/base.js", timeout: 5000 });
  const shared = names(BASE);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "wizards", id, wizard.script), "utf8"), sandbox, {
    filename: `wizards/${id}/${wizard.script}`,
    timeout: 5000,
  });
  // A name of base.js's would change it for base.js's own functions too.
  const code = fs.readFileSync(path.join(ROOT, "wizards", id, wizard.script), "utf8");
  for (const n of names(code)) if (shared.includes(n)) fail(`wizards/${id}`, `${wizard.script} defines ${n}, which wizards/base.js has`);
  const js = sandbox.wizard;
  for (const fn of ["available", "defaults", "run", "upgrade", "describe"]) {
    if (typeof js?.[fn] !== "function") throw new Error(`wizards/${id}/${wizard.script}: wizard has no ${fn}()`);
  }
  return js;
}

let failures = 0;
let count = 0;
let sweeps = 0;
const BOARDS = fs.readdirSync(path.join(ROOT, "boards")).filter((n) => n.endsWith(".json")).map((n) => path.basename(n, ".json")).sort();
function fail(where, what) {
  failures++;
  console.log(`${where}: ${what}`);
}

// The engine passes values in and out as JSON, so the test does too.
const io = (v) => JSON.parse(JSON.stringify(v));

// As the engine: a parameter for some families only is left out on the others.
const forFamily = (wizard, ctx) => wizard.parameters.filter((p) => !p.families || p.families.includes(ctx.fpga.family));

// The values a run gets, as the engine makes them: wizard.json's defaults,
// the script's defaults(), then `given`, less what shown_when hides.
function parameters(js, wizard, ctx, given) {
  const params = {};
  const mine = forFamily(wizard, ctx);
  for (const p of mine) params[p.id] = p.default;
  const better = io(js.defaults(io(ctx)));
  for (const p of mine) if (p.id in better) params[p.id] = better[p.id];
  Object.assign(params, given);
  for (const p of mine) {
    const shown = Object.entries(p.shown_when || {}).every(([k, vs]) => vs.includes(params[k]));
    if (!shown) delete params[p.id];
  }
  return params;
}

// The layout every run's code must have (docs/wizards.md): lines of at most
// 80 characters, and above the module its description in short lines, the
// first saying what it is and each after it one point, led by "// - ", as
// describe() writes it, never a wrapped paragraph.
function checkLayout(where, out) {
  for (const line of ((out.text || "") + (out.instantiation || "")).split("\n")) {
    if (line.length > 80) fail(where, `a line is longer than 80 characters: ${line}`);
  }
  const lines = (out.text || "").split("\n");
  const at = lines.findIndex((l) => l.startsWith("module "));
  if (at < 0) return;
  let start = at;
  while (start > 0 && lines[start - 1].startsWith("//")) start--;
  const desc = lines.slice(start, at);
  if (!desc.length) fail(where, "no description above the module");
  else if (desc[0].startsWith("// - ") || !desc.slice(1).every((l) => l.startsWith("// - "))) {
    fail(where, `the description above the module isn't in short lines (describe()):\n${desc.join("\n")}`);
  }
}

// The groups of a module's ports (docs/wizards.md): comment lines of their own
// in its port list, each with a name of its own and at least two ports, and the
// same groups, with the same ports, in its instantiation's connections.
function checkPortGroups(where, out) {
  const header = /^module [\s\S]*?^(?:\) )?\($([\s\S]*?)^\);$|^module \w+ \($([\s\S]*?)^\);$/m.exec(out.text || "");
  if (!header) return;
  const groups = [];
  for (const line of (header[1] ?? header[2]).split("\n")) {
    const name = /^\s*\/\/ (.*)$/.exec(line)?.[1];
    const port = /^\s*(?:input|output|inout)\b[^/=,]*?(\w+)\s*(?:[=,/]|$)/.exec(line)?.[1];
    if (name) groups.push({ name, ports: [] });
    else if (port && groups.length) groups[groups.length - 1].ports.push(port);
  }
  const connected = [];
  for (const line of (out.instantiation || "").split("\n")) {
    const name = /^    \/\/ (.*)$/.exec(line)?.[1];
    const port = /^    \.(\w+) *\(.*\),?$/.exec(line)?.[1];
    if (name) connected.push({ name, ports: [] });
    else if (port && connected.length) connected[connected.length - 1].ports.push(port);
  }
  if (out.instantiation && JSON.stringify(connected) !== JSON.stringify(groups)) {
    fail(where, `the instantiation's groups are ${JSON.stringify(connected)}, the module's ${JSON.stringify(groups)}`);
  }
  if (groups.length === 1) fail(where, `its only port group, ${groups[0].name}, needs no name`);
  if (new Set(groups.map((g) => g.name)).size < groups.length) fail(where, "two port groups have the same name");
  for (const g of groups) if (g.ports.length < 2) fail(where, `the port group ${g.name} has ${g.ports.length} ports, fewer than 2`);
}

// A Required parameter has no value in the Wizard (the instantiation's is
// only an example), so no result may come from it, and no warning may speak
// of the code "as instantiated". For each mode parameter (mode_for), the
// results whose values change with the parameter's value while it's fixed
// come from it; with the mode Required, or Port, none of them may be there.
function checkRequired(id, wizard, js) {
  const ctx = context({ board: "icesugar-1-5" });
  if (!wizard.families.includes(ctx.fpga.family) || js.available(io(ctx))) return;
  const inputs = (out) => [...out.text.matchAll(/^\s*input\s+wire\s+(?:\[[^\]]*\]\s*)?(\w+)/gm)].map((m) => m[1]);
  for (const mode of forFamily(wizard, ctx).filter((p) => p.mode_for)) {
    const value = wizard.parameters.find((p) => p.id === mode.mode_for);
    // The values that show the mode in the form, such as dividing by a number.
    const shown = Object.fromEntries(Object.entries(mode.shown_when || {}).map(([k, v]) => [k, v[0]]));
    const results = (given) => {
      const out = io(js.run(parameters(js, wizard, ctx, { ...shown, ...given }), io(ctx)));
      return out.error ? null : out;
    };
    const base = parameters(js, wizard, ctx, {})[value.id] ?? value.default;
    const tries = value.type === "number" ?
      [value.min, value.max, base * 2, base / 2, base + 1].filter((v) =>
        typeof v === "number" && v !== base && (value.min === undefined || v >= value.min) &&
        (value.max === undefined || v <= value.max)) : [];
    const first = results({ [mode.id]: "hard_coded", [value.id]: base });
    if (!first) continue;
    const from = new Set();
    for (const v of tries) {
      const other = results({ [mode.id]: "hard_coded", [value.id]: v });
      if (!other) continue;
      for (const r of first.results || []) {
        const o = (other.results || []).find((x) => x.id === r.id);
        if (!o || o.value !== r.value) from.add(r.id);
      }
    }
    for (const choice of mode.choices.filter((c) => c.value === "required" || c.value === "port")) {
      const where = `wizards/${id}, ${mode.id} ${choice.label}`;
      const out = results({ [mode.id]: choice.value });
      if (!out) {
        fail(where, "error");
        continue;
      }
      for (const r of out.results || []) {
        if (from.has(r.id) && !FROM_OTHERS[id]?.[value.id]?.includes(r.id)) fail(where, `the result ${r.id} comes from ${value.id}, which has no value`);
        if (/as instantiated/i.test(r.label)) fail(where, `the result ${r.id} is "${r.label}"`);
      }
      // The timing's rows: a name and a text per clock cycle, as
      // long as the others of its group.
      for (const r of out.timing || []) {
        if (typeof r.signal !== "string" || !r.signal || !r.values.length || r.values.some((v) => typeof v !== "string")
            || r.values.length !== out.timing.find((o) => o.group === r.group).values.length) fail(where, `timing row ${JSON.stringify(r)}`);
      }
      for (const w of out.warnings || []) {
        if (/as instantiated/i.test(w)) fail(where, `a warning speaks of the code as instantiated: ${w}`);
      }
      // The port is one more input, named as the number unless its unit is
      // another one (the DDS's step).
      const more = inputs(out).filter((n) => !inputs(first).includes(n));
      if (choice.value === "port" && more.length !== 1) fail(where, `one more input expected, for ${value.id}, not ${more.length}`);
    }
  }
}

const pllsSwept = new Set();

/**
 * Each suggested value fits its parameter, and works: the Wizard makes the
 * code with it, with nothing left to suggest.
 */
function checkBetterValues(where, js, wizard, ctx, given, out) {
  for (const s of out.better_values || []) {
    const p = wizard.parameters.find((p) => p.id === s.parameter);
    if (!p) {
      fail(where, `suggests values for ${s.parameter}, which isn't a parameter`);
      continue;
    }
    if (!s.label || !s.values.length) fail(where, `the better values for ${p.id} need a label and values`);
    for (const v of s.values) {
      if (v < p.min || v > p.max) fail(where, `suggests ${v} for ${p.id}, out of its limits`);
      const again = io(js.run(parameters(js, wizard, ctx, { ...given, [p.id]: v }), io(ctx)));
      if (again.error) fail(where, `suggests ${v} for ${p.id}, which gives: ${again.error}`);
      else if (again.better_values) fail(where, `suggests ${v} for ${p.id}, which has better values too`);
    }
  }
}

for (const id of fs.readdirSync(path.join(ROOT, "wizards")).sort()) {
  const dir = path.join(ROOT, "wizards", id);
  if (!fs.statSync(dir).isDirectory()) continue;
  const wizard = read(`wizards/${id}/wizard.json`);
  if (!wizard.script) continue;
  const testsFile = `wizards/${id}/tests.json`;
  if (!fs.existsSync(path.join(ROOT, testsFile))) {
    fail(`wizards/${id}`, "a Wizard with a script needs tests.json");
    continue;
  }
  const js = load(id, wizard);
  for (const test of read(testsFile).tests) {
    count++;
    const where = `${testsFile}: ${test.name}`;
    const ctx = context(test);
    const why = js.available(io(ctx));
    if (test.expect.unavailable !== undefined) {
      if (!why || !why.includes(test.expect.unavailable)) fail(where, `expected unavailable (${test.expect.unavailable}), got ${why}`);
      continue;
    }
    if (why) {
      fail(where, `unavailable: ${why}`);
      continue;
    }
    if (!wizard.families.includes(ctx.fpga.family)) {
      fail(where, `the Wizard doesn't list the ${ctx.fpga.family} family`);
    }
    for (const id of Object.keys(test.parameters || {})) {
      if (!forFamily(wizard, ctx).some((p) => p.id === id)) fail(where, `the parameter ${id} isn't for the ${ctx.fpga.family} family`);
    }
    const params = parameters(js, wizard, ctx, test.parameters);
    const out = io(js.run(params, io(ctx)));
    if (PRINT) console.log(`== ${where}\n${JSON.stringify({ ...out, text: undefined, instantiation: undefined })}\n${out.text || ""}${out.instantiation ? "\n-- instantiation\n" + out.instantiation : ""}`);
    if (test.expect.error !== undefined) {
      if (!out.error || !out.error.includes(test.expect.error)) fail(where, `expected the error "${test.expect.error}", got ${out.error || "no error"}`);
      continue;
    }
    if (out.error) {
      fail(where, `error: ${out.error}`);
      continue;
    }
    const about = io(js.describe(io(params), io(wizard)));
    if (test.expect.summary !== undefined && about.summary !== test.expect.summary) {
      fail(where, `summary is "${about.summary}", expected "${test.expect.summary}"`);
    }
    if (!about.summary || about.values.some((v) => !v.label || typeof v.text !== "string")) fail(where, `describe() gave ${JSON.stringify(about)}`);
    if (typeof out.text !== "string" || !out.text.endsWith("\n")) fail(where, "text must be a string ending with a new line");
    for (const [rid, value] of Object.entries(test.expect.results || {})) {
      const r = (out.results || []).find((x) => x.id === rid);
      if (!r) fail(where, `no result ${rid}`);
      else if (r.value !== value) fail(where, `${rid} is ${r.value}, expected ${value}`);
    }
    if (test.expect.emphasized !== undefined) {
      const got = (out.results || []).filter((r) => r.emphasize).map((r) => r.id).join(",");
      if (got !== test.expect.emphasized.join(",")) fail(where, `emphasized results are [${got}], expected [${test.expect.emphasized}]`);
    }
    // Each row as one text, "-" for an empty value.
    if (test.expect.timing !== undefined) {
      const got = Object.fromEntries((out.timing || []).map((r) => [(r.group ? r.group + ": " : "") + r.signal, r.values.map((v) => v || "-").join(" ")]));
      if (JSON.stringify(got) !== JSON.stringify(test.expect.timing)) {
        fail(where, `timing is ${JSON.stringify(got)}, expected ${JSON.stringify(test.expect.timing)}`);
      }
    }
    if (test.expect.better_values !== undefined) {
      const got = Object.fromEntries((out.better_values || []).map((s) => [s.parameter, s.values]));
      const want = test.expect.better_values;
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        fail(where, `better_values are ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
      }
    }
    checkBetterValues(where, js, wizard, ctx, test.parameters, out);
    checkLayout(where, out);
    checkPortGroups(where, out);
    const all = (out.text || "") + (out.instantiation || "");
    // A module with a clock and registers has a reset input (docs/wizards.md),
    // but for those in NO_RESET.
    const text = out.text || "";
    if (!NO_RESET.includes(id) && /input\s+wire\s+(\w+_)?clk\b/.test(text) && /\breg\b/.test(text) &&
        !/input\s+wire\s+(\w+_)?reset(_in)?\b/.test(text)) {
      fail(where, "a module with a clock and registers needs a reset input");
    }
    for (const s of test.expect.contains || []) {
      if (!all.includes(s)) fail(where, `the output doesn't contain "${s}"`);
    }
    for (const s of test.expect.lacks || []) {
      if (all.includes(s)) fail(where, `the output contains "${s}"`);
    }
    if (test.expect.module_name !== undefined && out.module_name !== test.expect.module_name) {
      fail(where, `module_name is ${out.module_name}, expected ${test.expect.module_name}`);
    }
    if (test.expect.file !== undefined && out.file !== test.expect.file) fail(where, `file is ${out.file}, expected ${test.expect.file}`);
  }
  // Every board the Wizard is available for, with its default values: the
  // layout holds for the values each board gives (its clock, its FPGA and
  // board names).
  for (const board of BOARDS) {
    const ctx = context({ board });
    if (!wizard.families.includes(ctx.fpga.family) || js.available(io(ctx))) continue;
    sweeps++;
    const out = io(js.run(parameters(js, wizard, ctx, {}), io(ctx)));
    if (!out.error) checkLayout(`wizards/${id} on ${board}, its defaults`, out);
    // The PLL's better values, for outputs over its whole range: once for each
    // FPGA and input clock.
    const pll = id === "pll" && [ctx.fpga.family, ctx.fpga.packer_device, parameters(js, wizard, ctx, {}).input_mhz].join();
    if (pll && !pllsSwept.has(pll)) {
      pllsSwept.add(pll);
      for (let mhz = 3; mhz <= 1000; mhz = Math.round(mhz * 1.13 * 1000) / 1000) {
        const given = { output_mhz: mhz };
        const near = io(js.run(parameters(js, wizard, ctx, given), io(ctx)));
        if (!near.error) checkBetterValues(`wizards/pll on ${board}, ${mhz} MHz`, js, wizard, ctx, given, near);
      }
    }
  }
  checkRequired(id, wizard, js);
}

if (failures) {
  console.log(`${failures} failures in ${count} Wizard tests and ${sweeps} runs on every board.`);
  process.exit(1);
}
console.log(`All ${count} Wizard tests passed, and ${sweeps} runs on every board.`);
