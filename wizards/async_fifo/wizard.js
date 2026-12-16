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
  list.forEach(function (p) { if (p[2] > 1) msb = Math.max(msb, String(p[2] - 1).length); });
  var rows = columns(list.map(function (p, i) {
    var left = String(p[2] - 1);
    while (left.length < msb) left = " " + left;
    return [p[0], p[1], p[2] > 1 ? "[" + left + ":0]" : "", p[3] + (i < list.length - 1 ? "," : "")];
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
function instantiation(decls, name, conns) {
  var width = 0;
  conns.forEach(function (c) { if (c[0].length > width) width = c[0].length; });
  var lines = decls.slice();
  lines.push(name + " " + name + "_i (");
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
function wiring(name, list, clock, fixed) {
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
  return instantiation(decls, name, conns);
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

// ---------- Block RAM sizes (memory Wizards) ----------

// The block RAM of each FPGA, in kbit, from the vendors' datasheets: the
// first pattern that matches its part number. iCE40 UltraPlus's SPRAM isn't
// counted: a RAM is put in it only when the design asks for it by name.
var BLOCK_RAM_KBIT = [
  [/^ICE40LP384/, 0], [/^ICE40(HX|LP)1K|^ICE5LP1K/, 64], [/^ICE5LP2K/, 80],
  [/^ICE40(HX|LP)4K|^ICE5LP4K/, 80], [/^ICE40(HX|LP)8K/, 128], [/^ICE40UP3K/, 80],
  [/^ICE40UP5K/, 120],
  [/^LFE5UM?5?G?-12F/, 576], [/^LFE5UM?5?G?-25F/, 1008], [/^LFE5UM?5?G?-45F/, 1944],
  [/^LFE5UM?5?G?-85F/, 3744],
  [/^GW1NZ?-[LUZ]V1/, 72], [/^GW1N(SR)?-[LU]V4/, 180], [/^GW1NR?-[LU]V9/, 468],
  [/^GW2AR?-LV18/, 828], [/^GW5A-[LE]V25/, 1008], [/^GW5AST-LV138/, 6120],
  [/^XC7A35T/, 1800], [/^XC7A50T/, 2700], [/^XC7A100T/, 4860], [/^XC7A200T/, 13140],
  [/^XC7S25/, 1620], [/^XC7S50/, 2700], [/^XC7S75/, 3240], [/^XC7S100/, 4320],
  [/^XC7Z007S/, 1800], [/^XC7Z010/, 2160], [/^XC7Z020/, 5040], [/^XC7Z030/, 9540],
  [/^XC7Z035/, 18000], [/^XC7Z045/, 19620], [/^XC7Z100/, 27180]
];

// The FPGA's block RAM in bits, or null when it isn't known.
function blockRamBits(context) {
  var part = context.fpga.part_number || "";
  for (var i = 0; i < BLOCK_RAM_KBIT.length; i++) {
    if (BLOCK_RAM_KBIT[i][0].test(part)) return BLOCK_RAM_KBIT[i][1] * 1024;
  }
  return null;
}

// A number of bits for people: "4 kbit", "1.5 kbit", "96 bits".
function bitsText(bits) {
  return bits < 1024 ? bits + " bits" : fmt(bits / 1024, 1) + " kbit";
}

// A warning when `bits` of memory won't fit in the FPGA's block RAM, or null.
function fitWarning(context, bits) {
  var have = blockRamBits(context);
  if (have === null || bits <= have) return null;
  return "It needs " + bitsText(bits) + " of memory, and the " + context.fpga.part_number +
    " has " + bitsText(have) + " of block RAM in all, so it won't fit. Make it smaller.";
}
// The checks the RAM and ROM Wizards share: names, sizes and the data file.
function memoryChecks(params, file) {
  var bad = badName("module name", params.module_name);
  if (bad) return bad;
  if (!(params.width >= 1 && params.width <= 128 && params.width === Math.floor(params.width))) {
    return "The width must be 1 to 128 bits.";
  }
  if (!(params.depth >= 2 && params.depth === Math.floor(params.depth))) {
    return "The depth must be 2 words or more.";
  }
  if (file && !/^[A-Za-z0-9_.\/-]+$/.test(file)) {
    return "The file, " + file + ", must be a path in the project made of letters, digits, " +
      "and . _ - / only.";
  }
  return null;
}

// The declaration of `mem`, the memory's words, with its comment.
function memoryDecl(width, depth) {
  return comment("  ", [
    "The words: mem is an array of " + depth + " words of " + width + (width > 1 ? " bits" : " bit") +
      ", mem[0] to mem[" + (depth - 1) + "], which the FPGA keeps in its block RAM."
  ]).concat(["  reg " + range(width) + "mem[0:" + (depth - 1) + "];"]);
}

// The lines that fill `mem` at the start: the file, or zeros. In a
// simulation, every word the file doesn't give starts at 0, as on the FPGA,
// not x; a build leaves the loop out (Logix Engine defines SYNTHESIZE), since
// the FPGA's block RAM starts at 0 by itself and yosys would unroll it.
function memoryInit(params, file, aw) {
  var zeros = "for (i = 0; i < " + params.depth + "; i = i + 1) mem[i] = " + dec(0, params.width) + ";";
  if (file) {
    var binary = params.file_format === "binary";
    return comment("  ", [
      "mem's words at the start, one per line in " + (binary ? "binary" : "hexadecimal") +
        ", from the project's file " + file + ". $readmem" + (binary ? "b" : "h") +
        " reads it into mem: in a build, its words go into the FPGA's block RAM."
    ]).concat([
      "`ifndef SYNTHESIZE",
      "  integer i;",
      "`endif",
      "  initial begin",
      "`ifndef SYNTHESIZE",
      "    // In a simulation, the words the file doesn't give start at 0, as they",
      "    // do on the FPGA, instead of unknown (x).",
      "    " + zeros,
      "`endif",
      "    $readmem" + (binary ? "b" : "h") + "(\"" + file + "\", mem);",
      "  end"
    ]);
  }
  return [
    "`ifndef SYNTHESIZE",
    "  // In a simulation, every word starts at 0, as it does on the FPGA. A",
    "  // build leaves this loop out: the block RAM starts at 0 by itself.",
    "  integer i;",
    "  initial " + zeros,
    "`endif"
  ];
}

// The results and warnings of a memory of `bits`.
function memoryResults(context, params, bits) {
  var results = [{ id: "bits", label: "Memory", value: bits, unit: "bits" }];
  var have = blockRamBits(context);
  var warning = fitWarning(context, bits);
  if (have) {
    results.push({ id: "share", label: "Share of the block RAM", value: Math.round(bits / have * 1000) / 10,
      unit: "%", emphasize: !!warning });
  }
  return { results: results, warnings: warning ? [warning] : [] };
}


// A FIFO module with one clock, first-word fall-through: read_data shows
// the oldest word whenever empty is 0, and read takes it. `depth` is a
// power of 2. Its lines, from "module" to "endmodule".
function fifoPorts(width, depth, noCount) {
  var c = bitsFor(depth);
  var list = [
    ["input", "wire", 1, "clk", "Acts on its rising edges"],
    ["input", "wire", 1, "reset", "1: empty it"],
    ["input", "wire", width, "write_data", "The word to store"],
    ["input", "wire", 1, "write", "1: store write_data"],
    ["output", "reg", 1, "full = 1'b0", "1: no room, write is ignored"],
    ["output", "reg", width, "read_data = " + dec(0, width), "The oldest word, unless empty"],
    ["output", "wire", 1, "empty", "1: nothing to read"],
    ["input", "wire", 1, "read", "1: take read_data"]
  ];
  if (!noCount) list.push(["output", "reg", c, "count = " + dec(0, c), "The words it holds"]);
  return list;
}

// With `noCount`, count is kept inside, not a port (the UART Wizard's).
function fifoModule(name, width, depth, noCount) {
  var a = bitsFor(depth - 1);
  var c = bitsFor(depth);
  var L = ["module " + name + " ("];
  L = L.concat(ports(fifoPorts(width, depth, noCount)));
  L.push(");");
  L = L.concat(memoryDecl(width, depth));
  if (noCount) {
    L.push("  // The words it holds, read_data's included.");
    L.push("  reg " + range(c) + "count = " + dec(0, c) + ";");
  }
  L.push("  // Where the next word written goes, and where the next word read comes");
  L.push("  // from. Each moves on by one per word and, past the last word, wraps");
  L.push("  // around to 0 by itself.");
  L.push("  reg " + range(a) + "write_addr = " + dec(0, a) + ";");
  L.push("  reg " + range(a) + "read_addr = " + dec(0, a) + ";");
  L.push("  // 1 while read_data holds a word, the oldest; empty is its opposite.");
  L.push("  reg read_valid = 1'b0;");
  L.push("  // put: a word goes in this cycle. take: read_data's word goes out.");
  L.push("  wire put = write && !full;");
  L.push("  wire take = read && read_valid;");
  L.push("  // read_data takes the next word from the memory when it's free or being");
  L.push("  // taken, and the memory holds a word that isn't in read_data yet (count");
  L.push("  // counts read_data's word too). {" + (c - 1) + "'d0, read_valid} widens read_valid to");
  L.push("  // count's " + c + " bits.");
  L.push("  wire load = (!read_valid || take) && count > {" + dec(0, c - 1) + ", read_valid};");
  L.push("  assign empty = !read_valid;");
  L.push("  // The memory and read_data, which reset leaves as they are.");
  L.push("  always @(posedge clk) begin");
  L.push("    if (put) mem[write_addr] <= write_data;");
  L.push("    if (load) read_data <= mem[read_addr];");
  L.push("  end");
  L.push("  always @(posedge clk) begin");
  L.push("    if (reset) begin");
  L.push("      write_addr <= " + dec(0, a) + ";");
  L.push("      read_addr <= " + dec(0, a) + ";");
  L.push("      read_valid <= 1'b0;");
  L.push("      count <= " + dec(0, c) + ";");
  L.push("      full <= 1'b0;");
  L.push("    end else begin");
  L.push("      if (put) write_addr <= write_addr + " + dec(1, a) + ";");
  L.push("      if (load) read_addr <= read_addr + " + dec(1, a) + ";");
  L.push("      if (load) read_valid <= 1'b1;");
  L.push("      else if (take) read_valid <= 1'b0;");
  L.push("      // count goes up by one when a word goes in, down when one goes out,");
  L.push("      // and stays when both happen in the same cycle.");
  L.push("      if (put && !take) count <= count + " + dec(1, c) + ";");
  L.push("      else if (take && !put) count <= count - " + dec(1, c) + ";");
  L.push("      // full turns on as a word fills the last free place, and off as a");
  L.push("      // word goes out.");
  L.push("      if (put && !take && count == " + dec(depth - 1, c) + ") full <= 1'b1;");
  L.push("      else if (take) full <= 1'b0;");
  L.push("    end");
  L.push("  end");
  L.push("endmodule");
  return L;
}

// The checks both FIFO Wizards share; `least` is the smallest depth.
function fifoChecks(params, least) {
  var bad = badName("module name", params.module_name);
  if (bad) return bad;
  if (!(params.width >= 1 && params.width <= 128 && params.width === Math.floor(params.width))) {
    return "The width must be 1 to 128 bits.";
  }
  var d = params.depth;
  if (!(d >= least && d <= 65536 && Math.pow(2, Math.round(Math.log(d) / Math.LN2)) === d)) {
    return "The depth must be a power of 2 from " + least + " to 65536, such as 16, 512 or 4096.";
  }
  return null;
}

// ---------- The FIFO Wizard (two clocks) ----------

function available(context) { return null; }

function defaults(context) {
  // Nothing on the board changes this Wizard's starting values.
  return {};
}

function run(params, context) {
  var name = params.module_name;
  var bad = fifoChecks(params, 4);
  if (bad) return { error: bad };
  var w = params.width, depth = params.depth;
  var a = bitsFor(depth - 1), p = a + 1;
  var top = "[" + a + ":" + (a - 1) + "]", rest = a > 2 ? "[" + (a - 2) + ":0]" : "[0]";
  var L = describe("FIFO with two clocks: words written on write_clk come out on read_clk.", [
    "It holds up to " + depth + " words of " + w + " bits.",
    "Words come out in the order they went in.",
    "read_data shows the oldest word when empty is 0 (first-word fall-through).",
    "read takes that word.",
    "Each side reads the other's position in Gray code.",
    "In Gray code, only one bit changes at a time.",
    "It reaches that side through two flip-flops on that side's clock.",
    "So full and empty may stay on a few cycles too long, but never too short."
  ]);
  L.push("module " + name + " (");
  var portList = [
    ["input", "wire", 1, "write_clk", "The write side's clock"],
    ["input", "wire", 1, "write_reset", "1: empty it, with read_reset"],
    ["input", "wire", w, "write_data", "The word to store"],
    ["input", "wire", 1, "write", "1: store write_data"],
    ["output", "reg", 1, "full = 1'b0", "1: no room, write is ignored"],
    ["input", "wire", 1, "read_clk", "The read side's clock"],
    ["input", "wire", 1, "read_reset", "1: empty it, with write_reset"],
    ["output", "reg", w, "read_data = " + dec(0, w), "The oldest word, unless empty"],
    ["output", "wire", 1, "empty", "1: nothing to read"],
    ["input", "wire", 1, "read", "1: take read_data"]
  ];
  L = L.concat(ports(portList));
  L.push(");");
  L = L.concat(memoryDecl(w, depth));
  L = L.concat(comment("  ", [
    "Each side's position: the words written (write_bin) or taken from the memory " +
      "(read_bin) since the start, counted with one bit more than an address needs, " +
      "so a lap ahead (full) differs from level (nothing in the memory). Its low " +
      a + " bits are the address in mem. write_gray and read_gray hold the same " +
      "count in Gray code, for the other side to read."
  ]));
  L.push("  reg " + range(p) + "write_bin = " + dec(0, p) + ";");
  L.push("  reg " + range(p) + "write_gray = " + dec(0, p) + ";");
  L.push("  reg " + range(p) + "read_bin = " + dec(0, p) + ";");
  L.push("  reg " + range(p) + "read_gray = " + dec(0, p) + ";");
  L = L.concat(comment("  ", [
    "The write side's copy of read_gray, through two flip-flops on write_clk: " +
      "the first may catch it while it changes, and the second gives it a whole " +
      "cycle to settle."
  ]));
  L.push("  reg " + range(p) + "read_gray_w0 = " + dec(0, p) + ";");
  L.push("  reg " + range(p) + "read_gray_w1 = " + dec(0, p) + ";");
  L.push("  // put: write_data goes in at this rising edge of write_clk, when write is 1,");
  L.push("  // full is 0 and write_reset is 0. full means the memory's places are all");
  L.push("  // taken (read_data may hold one word more). While full, write is ignored,");
  L.push("  // even when a read in the same cycle makes room: full turns off about three");
  L.push("  // write_clk cycles after the read.");
  L.push("  wire put = write && !full && !write_reset;");
  L = L.concat(comment("  ", [
    "write_bin's next value: {" + a + "'d0, put} widens put to " + p + " bits, and " +
      "(x >> 1) ^ x turns a count x into Gray code."
  ]));
  L.push("  wire " + range(p) + "write_bin_next = write_bin + {" + a + "'d0, put};");
  L.push("  wire " + range(p) + "write_gray_next = (write_bin_next >> 1) ^ write_bin_next;");
  L.push("  // The memory, which reset leaves as it is.");
  L.push("  always @(posedge write_clk) begin");
  L.push("    if (put) mem[write_bin[" + (a - 1) + ":0]] <= write_data;");
  L.push("  end");
  L.push("  always @(posedge write_clk) begin");
  L.push("    if (write_reset) begin");
  L.push("      write_bin    <= " + dec(0, p) + ";");
  L.push("      write_gray   <= " + dec(0, p) + ";");
  L.push("      read_gray_w0 <= " + dec(0, p) + ";");
  L.push("      read_gray_w1 <= " + dec(0, p) + ";");
  L.push("      full         <= 1'b0;");
  L.push("    end else begin");
  L.push("      write_bin    <= write_bin_next;");
  L.push("      write_gray   <= write_gray_next;");
  L.push("      read_gray_w0 <= read_gray;");
  L.push("      read_gray_w1 <= read_gray_w0;");
  L.push("      // Full: the write side is a whole lap ahead of the read side, which in");
  L.push("      // Gray code is the top two bits inverted and the others equal.");
  L.push("      full         <= write_gray_next == {~read_gray_w1" + top + ", read_gray_w1" + rest + "};");
  L.push("    end");
  L.push("  end");
  L.push("  // The read side's copy of write_gray, through two flip-flops on read_clk.");
  L.push("  reg " + range(p) + "write_gray_r0 = " + dec(0, p) + ";");
  L.push("  reg " + range(p) + "write_gray_r1 = " + dec(0, p) + ";");
  L.push("  // 1 while the memory holds words that read_data hasn't taken: the read");
  L.push("  // side's position, after this cycle's load, isn't level with the write");
  L.push("  // side's.");
  L.push("  reg words = 1'b0;");
  L.push("  // 1 while read_data holds a word, the oldest; empty is its opposite.");
  L.push("  reg read_valid = 1'b0;");
  L.push("  // take: read_data's word goes out at this rising edge of read_clk, when read");
  L.push("  // is 1, empty is 0 and read_reset is 0. While empty, read is ignored, even");
  L.push("  // when a word is written in the same cycle: it shows on read_data, with");
  L.push("  // empty 0, about four read_clk cycles after the write.");
  L.push("  wire take = read && read_valid && !read_reset;");
  L.push("  // read_data takes the next word from the memory when it's free or being");
  L.push("  // taken, and the memory holds one.");
  L.push("  wire load = (!read_valid || take) && words && !read_reset;");
  L.push("  wire " + range(p) + "read_bin_next = read_bin + {" + a + "'d0, load};");
  L.push("  wire " + range(p) + "read_gray_next = (read_bin_next >> 1) ^ read_bin_next;");
  L.push("  assign empty = !read_valid;");
  L.push("  // read_data, which reset leaves as it is.");
  L.push("  always @(posedge read_clk) begin");
  L.push("    if (load) read_data <= mem[read_bin[" + (a - 1) + ":0]];");
  L.push("  end");
  L.push("  always @(posedge read_clk) begin");
  L.push("    if (read_reset) begin");
  L.push("      read_valid    <= 1'b0;");
  L.push("      read_bin      <= " + dec(0, p) + ";");
  L.push("      read_gray     <= " + dec(0, p) + ";");
  L.push("      write_gray_r0 <= " + dec(0, p) + ";");
  L.push("      write_gray_r1 <= " + dec(0, p) + ";");
  L.push("      words         <= 1'b0;");
  L.push("    end else begin");
  L.push("      if (load) read_valid <= 1'b1;");
  L.push("      else if (take) read_valid <= 1'b0;");
  L.push("      read_bin      <= read_bin_next;");
  L.push("      read_gray     <= read_gray_next;");
  L.push("      write_gray_r0 <= write_gray;");
  L.push("      write_gray_r1 <= write_gray_r0;");
  L.push("      words         <= read_gray_next != write_gray_r1;");
  L.push("    end");
  L.push("  end");
  L.push("endmodule");

  var r = memoryResults(context, params, w * depth);
  return {
    text: verible(L), file: name + ".v", instantiation: wiring(name, portList, "write_clk"),
    results: r.results, warnings: r.warnings
  };
}
