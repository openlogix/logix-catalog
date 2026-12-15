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

// ---------- The Counter Wizard ----------

function available(context) { return null; }

function defaults(context) {
  // Nothing on the board changes this Wizard's starting values.
  return {};
}

function run(params, context) {
  var name = params.module_name;
  var bad = badName("module name", name);
  if (bad) return { error: bad };
  var n = params.modulus;
  if (!(n >= 2 && n <= 4294967296 && n === Math.floor(n))) {
    return { error: "The counter must count 2 to 4294967296 values." };
  }
  var dir = params.direction;  // up, down or up_down
  var w = bitsFor(n - 1);
  var full = Math.pow(2, w) === n;
  var last = dec(n - 1, w), zero = dec(0, w), one = dec(1, w);
  var L = comment("", [
    "Counter: " + (dir === "up" ? "counts up" : dir === "down" ? "counts down" : "counts up or down") +
      " through " + n + " values, 0 to " + (n - 1) + ", one step a cycle" +
      (params.enable ? " while enable is 1" : "") + ", and wraps around."
  ]);
  var p = [["input", "wire", 1, "clk", "The clock"]];
  if (params.enable) p.push(["input", "wire", 1, "enable", "1: count this cycle"]);
  if (dir === "up_down") p.push(["input", "wire", 1, "down", "1: count down, 0: up"]);
  if (params.clear) p.push(["input", "wire", 1, "clear", "1: back to 0, before counting"]);
  if (params.load) {
    p.push(["input", "wire", 1, "load", "1: take load_value, before counting"]);
    p.push(["input", "wire", w, "load_value", "At most " + (n - 1)]);
  }
  p.push(["output", "reg", w, "count = " + zero, "The count, 0 to " + (n - 1)]);
  // Counting up with no enable, wrap is a register itself; otherwise registers
  // that follow count make it with the inputs.
  var regWrap = dir === "up" && !params.enable;
  var atLast = regWrap ? "wrap" : "at_last";
  var useLast = dir !== "down", useAbove = dir !== "up";
  p.push(["output", regWrap ? "reg" : "wire", 1, regWrap ? "wrap = 1'b0" : "wrap",
    dir === "up" ? "1 in the step from " + (n - 1) + " to 0" :
    dir === "down" ? "1 in the step from 0 to " + (n - 1) : "1 in a step that wraps around"]);
  L.push("module " + name + " (");
  L = L.concat(ports(p));
  L.push(");");
  var en = params.enable ? "enable && " : "";
  var up = "count == " + last, down = "count == " + zero;
  var upNext = full ? "count + " + one : "(" + up + ") ? " + zero + " : count + " + one;
  var downNext = full ? "count - " + one : "(" + down + ") ? " + last + " : count - " + one;
  // The flags are set in the same steps as count, a cycle early, so wrap comes
  // from registers rather than from comparing count.
  if (regWrap) {
    L = L.concat(comment("  ", ["wrap is set a cycle early, in the step to " + (n - 1) +
      ", so it comes straight from a register."]));
  } else {
    var what = [];
    if (useLast) what.push("at_last is 1 while count is " + (n - 1));
    if (useAbove) what.push("above_0 is 1 while count isn't 0 (that way round, so it starts at 0)");
    L = L.concat(comment("  ", [what.join(", and ") + ": " + (what.length > 1 ? "registers" : "a register") +
      " set a cycle early, in the same steps as count, so wrap needs no comparison of count."]));
  }
  if (useLast && !regWrap) L.push("  reg at_last = 1'b0;");
  if (useAbove) L.push("  reg above_0 = 1'b0;");
  if (dir === "up" && !regWrap) L.push("  assign wrap = " + en + "at_last;");
  else if (dir === "down") L.push("  assign wrap = " + en + "!above_0;");
  else if (dir === "up_down") L.push("  assign wrap = " + en + "(down ? !above_0 : at_last);");
  // The statements of one step: count's new value and the flags that follow it.
  var step = function (cnt, lastIs, aboveIs) {
    var st = ["count <= " + cnt + ";"];
    if (useLast) st.push(atLast + " <= " + lastIs + ";");
    if (useAbove) st.push("above_0 <= " + aboveIs + ";");
    return st;
  };
  var lastM1 = dec(n - 2, w);
  var upStep = step(upNext, "count == " + lastM1, "count != " + last);
  var downStep = step(downNext, "count == " + zero, "count != " + one);
  // Opens a branch in begin, on the line of the end before it for an else.
  var open = function (ind, head) {
    var prev = L[L.length - 1];
    if (/^else/.test(head) && prev === ind + "end") L[L.length - 1] = prev + " " + head + " begin";
    else L.push(ind + head + " begin");
  };
  // One branch: on one line when it has one statement, else in begin and end.
  var emit = function (ind, head, st) {
    if (st.length === 1) { L.push(ind + (head ? head + " " : "") + st[0]); return; }
    if (!head) { st.forEach(function (x) { L.push(ind + x); }); return; }
    open(ind, head);
    st.forEach(function (x) { L.push(ind + "  " + x); });
    L.push(ind + "end");
  };
  // What the count does after its last value, as the code shows it.
  var after = function (down) {
    if (!full) return down ? "after 0 it goes back to " + (n - 1) : "after " + (n - 1) + " it goes back to 0";
    var b = w === 1 ? "1 bit" : w + " bits";
    return down ? "after 0 it wraps to " + (n - 1) + " by itself (0 - 1 gives " + (n - 1) + " in " + b + ")" :
      "after " + (n - 1) + " it wraps to 0 by itself (" + n + " doesn't fit in " + b + ")";
  };
  var steps = dir === "up_down" ? "Counting up, " + after(false) + "; counting down, " + after(true) + "." :
    after(dir === "down").replace(/^a/, "A") + ".";
  var first = params.clear && params.load ? " clear comes first, then load, then counting." :
    params.clear ? " clear comes before counting." : params.load ? " load comes before counting." : "";
  L = L.concat(comment("  ", ["count takes a step each cycle" + (params.enable ? " while enable is 1" : "") +
    "." + first + " " + steps]));
  L.push("  always @(posedge clk) begin");
  var kw = "if";
  if (params.clear) {
    emit("    ", "if (clear)", step(zero, "1'b0", "1'b0"));
    kw = "else if";
  }
  if (params.load) {
    emit("    ", kw + " (load)", step("load_value", "load_value == " + last, "load_value != " + zero));
    kw = "else if";
  }
  var head = params.enable ? (kw + " (enable)") : (kw === "if" ? "" : "else");
  if (dir === "up_down") {
    var ind = head ? "      " : "    ";
    if (head) open("    ", head);
    emit(ind, "if (down)", downStep);
    emit(ind, "else", upStep);
    if (head) L.push("    end");
  } else {
    emit("    ", head, dir === "up" ? upStep : downStep);
  }
  L.push("  end");
  L.push("endmodule");
  return {
    text: verible(L), file: name + ".v", instantiation: wiring(name, p),
    results: [{ id: "bits", label: "Bits", value: w }]
  };
}
