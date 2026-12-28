// ---------- Shared by every Wizard's script (each file stands alone) ----------

// Generated lines are at most 80 characters, indentation included
// (docs/wizards.md).
var WIDTH = 80;

var NET = /^[A-Za-z_][A-Za-z0-9_$]*$/;

// The board's clocks, in its order.
function clocks(context) {
  var out = [];
  var resources = context.board.resources || {};
  for (var name in resources) {
    var r = resources[name];
    if (r.type === "clock") out.push({ name: name, pin: r.pin, mhz: r.mhz });
  }
  return out;
}

// The board's first resource of a type, with its name, or null.
function resource(context, type) {
  var resources = context.board.resources || {};
  for (var name in resources) {
    if (resources[name].type === type) return { name: name, r: resources[name] };
  }
  return null;
}

// A number with up to `digits` decimals, without trailing zeros.
function fmt(x, digits) {
  var s = x.toFixed(digits);
  if (s.indexOf(".") >= 0) s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s;
}

// A number, sized and in decimal.
function dec(value, width) { return width + "'d" + value; }

// The bits that hold every number from 0 to n (at least 1).
function bitsFor(n) {
  var b = 1;
  while (Math.pow(2, b) <= n) b++;
  return b;
}

// [W-1:0], or nothing for one bit.
function range(width) { return width > 1 ? "[" + (width - 1) + ":0] " : ""; }

// Comment lines at `ind`: each of `parts` starts a line, and one too long
// wraps at a space.
function comment(ind, parts) {
  var lines = [];
  parts.forEach(function (part) {
    var line = ind + "//";
    part.split(" ").forEach(function (word) {
      if (line.length > ind.length + 2 && line.length + 1 + word.length > WIDTH) {
        lines.push(line);
        line = ind + "//";
      }
      line += " " + word;
    });
    lines.push(line);
  });
  return lines;
}

// The description above the module (docs/wizards.md): `first` says what
// it is and does, then one line per point, never wrapped.
function describe(first, points) {
  return ["// " + first].concat(points.map(function (p) { return "// - " + p; }));
}

function pad(s, n) { while (s.length < n) s += " "; return s; }

// A module's ports, as Verible formats them: direction, kind, width and
// name in columns, and the comments lined up after the longest line.
// `list` is a list of [direction, kind, width, name, comment], where name
// may carry a starting value ("rx_valid = 1'b0").
function ports(list) {
  // Verible pads the ranges' left numbers to one width: [ 2:0] by [29:0].
  var msb = 0;
  // A width may also be a parameter's name, such as W: [W-1:0].
  var wide = function (p) { return typeof p[2] === "string" || p[2] > 1; };
  var left = function (p) { return typeof p[2] === "string" ? p[2] + "-1" : String(p[2] - 1); };
  list.forEach(function (p) { if (wide(p)) msb = Math.max(msb, left(p).length); });
  var rows = columns(list.map(function (p, i) {
    var l = left(p);
    while (l.length < msb) l = " " + l;
    return [p[0], p[1], wide(p) ? "[" + l + ":0]" : "", p[3] + (i < list.length - 1 ? "," : "")];
  }), "    ");
  return withComments(rows, list.map(function (p) { return p[4]; }));
}

// Lines with their comments lined up, two spaces after the longest line.
function withComments(lines, notes) {
  var at = 0;
  lines.forEach(function (l, i) { if (notes[i]) at = Math.max(at, l.length); });
  return lines.map(function (l, i) { return notes[i] ? pad(l, at) + "  // " + notes[i] : l; });
}

// The instantiation of a module, as Verible formats it: its ports' names
// aligned. `conns` is a list of [port, net].
function instantiation(decls, name, conns, overrides) {
  var width = 0;
  conns.forEach(function (c) { if (c[0].length > width) width = c[0].length; });
  var lines = decls.slice();
  if (overrides && overrides.length) {
    lines.push(name + " #(");
    overrides.forEach(function (o, i) {
      lines.push("    ." + o[0] + "(" + o[1] + ")" + (i < overrides.length - 1 ? "," : ""));
    });
    lines.push(") " + name + "_i (");
  } else {
    lines.push(name + " " + name + "_i (");
  }
  conns.forEach(function (c, i) {
    lines.push("    ." + pad(c[0], width) + "(" + c[1] + ")" + (i < conns.length - 1 ? "," : ""));
  });
  lines.push(");");
  return lines.join("\n") + "\n";
}

// The instantiation of a module from its ports (as ports() takes them):
// its clock port (clk, or the one given) on the net clk, a port in fixed
// on the board net it names, and every other port on a wire named
// <module>_<port>, declared above it, which you rename or connect. A reset
// input starts tied to 0, so the module runs as it is.
function wiring(name, list, clock, fixed, overrides) {
  var decls = [], conns = [];
  list.forEach(function (p) {
    var port = p[3].split(" ")[0];
    if (port === (clock || "clk")) { conns.push([port, "clk"]); return; }
    if (fixed && fixed[port]) { conns.push([port, fixed[port]]); return; }
    var net = name + "_" + port;
    decls.push("wire " + range(p[2]) + net +
      (p[0] === "input" && /reset$/.test(port) ? " = 1'b0;  // 1 resets " + name : ";"));
    conns.push([port, net]);
  });
  return instantiation(decls, name, conns, overrides);
}

// Checks names given in the form: the first problem, or null.
function badName(label, value) {
  return NET.test(value) ? null : "The " + label + ", " + value + ", isn't a Verilog name.";
}

// Lines of columns, each column padded to its widest cell, as Verible
// aligns them. A row is a list of cells; empty cells take no space.
function columns(rows, ind) {
  var widths = [];
  rows.forEach(function (row) {
    row.forEach(function (cell, i) {
      if (cell !== "" && i < row.length - 1) widths[i] = Math.max(widths[i] || 0, cell.length);
    });
  });
  return rows.map(function (row) {
    var line = "";
    var last = row.length - 1;
    while (last > 0 && row[last] === "") last--;
    for (var i = 0; i <= last; i++) {
      if (widths[i] === undefined && row[i] === "") continue;
      line += i < last ? pad(row[i], widths[i] || 0) + " " : row[i];
    }
    return ind + line.replace(/\s+$/, "");
  });
}

// Lines with each run of consecutive "<=" assignments at one indentation
// lined up, as Verible lines them up.
function alignAssignments(lines) {
  var re = /^(\s*)([A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?)\s*<= (.*)$/;
  var out = lines.slice();
  var i = 0;
  while (i < out.length) {
    var m = re.exec(out[i]);
    if (!m) { i++; continue; }
    var j = i, width = 0;
    while (j < out.length) {
      var n = re.exec(out[j]);
      if (!n || n[1] !== m[1]) break;
      width = Math.max(width, n[2].length);
      j++;
    }
    for (var k = i; k < j; k++) {
      var p = re.exec(out[k]);
      out[k] = p[1] + pad(p[2], width) + " <= " + p[3];
    }
    i = j;
  }
  return out;
}

// Lines with each run of consecutive declarations at one indentation
// given ranges of one width ("[ 9:0]" next to "[13:0]") when each of them
// has a range, as Verible lines them up. Verible leaves a run with a
// declaration without a range as it is.
function alignRanges(lines) {
  var decl = /^(\s*)(reg|wire)\b/;
  var re = /^(\s*)(reg|wire) \[ *(\d+):0\] (.*)$/;
  var out = lines.slice();
  var i = 0;
  while (i < out.length) {
    var m = decl.exec(out[i]);
    if (!m) { i++; continue; }
    var j = i, width = 0, all = true;
    while (j < out.length) {
      var d = decl.exec(out[j]);
      if (!d || d[1] !== m[1]) break;
      var n = re.exec(out[j]);
      if (n) width = Math.max(width, n[3].length); else all = false;
      j++;
    }
    for (var k = i; all && k < j; k++) {
      var p = re.exec(out[k]);
      var msb = p[3];
      while (msb.length < width) msb = " " + msb;
      out[k] = p[1] + p[2] + " [" + msb + ":0] " + p[4];
    }
    i = j;
  }
  return out;
}

// The text of generated lines, lined up as Verible lines them up.
function verible(lines) { return alignRanges(alignAssignments(lines)).join("\n") + "\n"; }

// ---------- The Random Number Wizard ----------

// The generator is xorshift32 (Marsaglia, shifts 13, 17 and 5): it goes
// through all 2^32 - 1 states but 0. A one-step LFSR isn't used: read every
// cycle, its numbers are the last ones moved by a bit.
//
// The generator is linear (XOR only), so seeds that differ in a few bits
// would give numbers that stay related, however long it runs. So the seed
// is mixed first, for MIX steps, with ANDs of the state's low half XORed
// into its high half. Each such step can be undone, so two seeds never meet
// in one state, and only 0 leads to 0, so no seed leads to 0, where the
// generator would stop. Checked for every seed against its 64 neighbors:
// 4 steps still show a relation, 5 don't.
var MIX = 5;

function available(context) { return null; }

function defaults(context) {
  // Nothing on the board changes this Wizard's starting values.
  return {};
}

function run(params, context) {
  var name = params.module_name;
  var bad = badName("module name", name);
  if (bad) return { error: bad };
  // BITS, as a parameter, sets the size where the module is instantiated;
  // a required one shows 8 there.
  var mode = params.bits_mode || "hard_coded";
  var byParam = mode !== "hard_coded";
  var exW = mode === "required" ? 8 : params.bits;
  if (!(exW >= 1 && exW <= 32 && exW === Math.floor(exW))) {
    return { error: "The numbers have 1 to 32 bits. Choose a number in that range." };
  }
  var w = byParam ? "BITS" : exW;
  var points = [];
  if (mode === "optional") points.push("BITS, the bits of a number, is " + exW + " unless the instantiation sets it.");
  if (mode === "required") points.push("BITS, the bits of a number, has no default: the instantiation sets it.");
  if (byParam) points.push("BITS is 1 to 32.");
  points = points.concat([
    "Every value of number is equally likely.",
  ].concat(byParam || exW === 32 ? [
    (byParam ? "With 32 bits, it" : "It") + " is never 0, but before the first number."
  ] : []).concat([
    "next moves to a new number, which is there in the following cycle.",
    "next can stay 1, for a new number every cycle.",
    "seed chooses the sequence: the same seed gives the same numbers again.",
    "seed is read when the FPGA starts and while reset is 1, at no other time.",
    "Every seed works, 0 included, and seeds next to each other are unrelated.",
    "The first number comes " + (MIX + 2) + " cycles after the start, " + (MIX + 1) + " after a reset.",
    "Until then, number is 0 and next is ignored.",
    "The sequence repeats after 4294967295 numbers.",
    "For 0 to N - 1, multiply number by N and keep the bits above its own.",
    "Such as 16 bits and N = 6: with product = number * 19'd6, product[18:16].",
    "Give number 10 bits more than N needs, so its values stay equally likely.",
    "Don't use it for passwords or keys: the numbers can be predicted."
  ]));
  var one = !byParam && exW === 1;
  var L = describe("Random numbers: " + w + (one ? " bit" : " bits") + " each, in a sequence that seed chooses.", points);
  var zero = byParam ? "'0" : dec(0, w);
  var p = [
    ["input", "wire", 1, "clk", "The clock"],
    ["input", "wire", 1, "reset", "1: start again, from seed"],
    ["input", "wire", 16, "seed", "Chooses the sequence"],
    ["input", "wire", 1, "next", "1: move to the next number"],
    ["output", "reg", w, "number = " + zero, "The random number"]
  ];
  if (byParam) {
    L.push("module " + name + " #(");
    L.push(mode === "optional" ? "    parameter integer BITS = " + exW + "  // 1 to 32" :
      "    parameter integer BITS  // required, 1 to 32");
    L.push(") (");
  } else {
    L.push("module " + name + " (");
  }
  L = L.concat(ports(p));
  L.push(");");
  if (byParam) {
    L.push("  // A BITS out of its range stops the build.");
    L.push("  if (BITS < 1 || BITS > 32) begin : g_bits_check");
    L.push("    $error(\"BITS must be 1 to 32.\");");
    L.push("  end");
  }
  var low = byParam ? "32-BITS" : 32 - exW;
  var top = one ? "state[31]" : "state[31:" + low + "]";
  L = L.concat([
    "  // state is the generator's 32 bits. Each number is its top bits.",
    "  // phase counts the cycles from the start or a reset:",
    "  // - 0: take the seed (only at the start; a reset takes it by itself).",
    "  // - 1 to " + MIX + ": mix the seed, so that each of its bits changes them all.",
    "  // - " + (MIX + 1) + ": give the first number.",
    "  // - " + (MIX + 2) + ": running. It stays there, and next gives each number.",
    "  reg [31:0] state = 32'd0;",
    "  reg [2:0] phase = 3'd0;",
    "  wire mixing = phase < 3'd" + (MIX + 1) + ";",
    "  wire first = phase == 3'd" + (MIX + 1) + ";",
    "",
    "  // While it mixes the seed, bits 31 to 16 change where two of the bits 15",
    "  // to 0 are both 1. {a, b} joins bits: here, bits 15 to 0 rotated by 5 and",
    "  // by 11 places.",
    "  wire [15:0] both = {state[10:0], state[15:11]} & {state[4:0], state[15:5]};",
    "  wire [31:0] mixed = mixing ? state ^ {both, 16'd0} : state;",
    "",
    "  // The state that follows: three times, XOR it with itself, shifted.",
    "  // The shifts are by fixed amounts, so they're only wires, and take no cycles.",
    "  // This goes through every 32-bit value but 0 (Marsaglia's xorshift32).",
    "  wire [31:0] step_1 = mixed ^ (mixed << 13);",
    "  wire [31:0] step_2 = step_1 ^ (step_1 >> 17);",
    "  wire [31:0] step_3 = step_2 ^ (step_2 << 5);",
    "",
    "  always @(posedge clk) begin",
    "    if (reset || phase == 3'd0) begin",
    "      // The bits joined to seed only keep state from being 0.",
    "      state  <= {16'b1001111000110111, seed};",
    "      phase  <= 3'd1;",
    "      number <= " + zero + ";",
    "    end else begin",
    "      if (mixing || first) phase <= phase + 3'd1;",
    "      if (mixing || first || next) state <= step_3;",
    "      if (first || (next && !mixing)) number <= " + top + ";",
    "    end",
    "  end",
    "endmodule"
  ]);
  // The instantiation's wires have the example's width, and seed starts at 1.
  var ex = p.map(function (q) { return q[2] === "BITS" ? [q[0], q[1], exW, q[3], q[4]] : q; });
  var inst = wiring(name, ex, null, null, mode === "required" ? [["BITS", exW]] : null)
    .replace(name + "_seed;", name + "_seed = 16'd1;  // Chooses the sequence");
  return {
    text: verible(L), file: name + (byParam ? ".sv" : ".v"), instantiation: inst,
    // A name that says its size, such as random_8bit.
    module_name: byParam ? "random" : "random_" + w + "bit"
  };
}
