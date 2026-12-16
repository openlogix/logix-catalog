#!/usr/bin/env node
// Runs every Wizard's tests (wizards/<id>/tests.json) in Node, the way
// Logix Engine runs Wizards (docs/wizards.md): the script alone in a
// fresh sandbox, with the Wizard context the engine gives it, built here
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
// lacks, an error, or the Wizard unavailable.

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PRINT = process.argv.includes("--print");
// Wizards whose modules need no reset input: memories, which a reset can't
// clear, and the Reset Generator, the reset's source, whose input is a field.
const NO_RESET = ["ram", "rom", "reset_gen"];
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

function load(id, wizard) {
  const sandbox = Object.create(null);
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, "wizards", id, wizard.script), "utf8"), sandbox, {
    filename: `wizards/${id}/${wizard.script}`,
    timeout: 5000,
  });
  for (const fn of ["available", "defaults", "run"]) {
    if (typeof sandbox[fn] !== "function") throw new Error(`${wizard.script} has no ${fn}()`);
  }
  return sandbox;
}

let failures = 0;
let count = 0;
function fail(where, what) {
  failures++;
  console.log(`${where}: ${what}`);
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
    // The engine passes values in and out as JSON, so the test does too.
    const io = (v) => JSON.parse(JSON.stringify(v));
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
    // As the engine: a parameter for some families only is left out on the others.
    const params = {};
    const forFamily = wizard.parameters.filter((p) => !p.families || p.families.includes(ctx.fpga.family));
    for (const p of forFamily) params[p.id] = p.default;
    const better = io(js.defaults(io(ctx)));
    for (const p of forFamily) if (p.id in better) params[p.id] = better[p.id];
    for (const id of Object.keys(test.parameters || {})) {
      if (!forFamily.some((p) => p.id === id)) fail(where, `the parameter ${id} isn't for the ${ctx.fpga.family} family`);
    }
    Object.assign(params, test.parameters);
    // As the engine: a parameter its shown_when hides is left out.
    for (const p of forFamily) {
      const shown = Object.entries(p.shown_when || {}).every(([k, vs]) => vs.includes(params[k]));
      if (!shown) delete params[p.id];
    }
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
    const all = (out.text || "") + (out.instantiation || "");
    // Generated lines are at most 80 characters (docs/wizards.md).
    for (const line of all.split("\n")) {
      if (line.length > 80) fail(where, `a line is longer than 80 characters: ${line}`);
    }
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
}

if (failures) {
  console.log(`${failures} of ${count} Wizard tests failed.`);
  process.exit(1);
}
console.log(`All ${count} Wizard tests passed.`);
