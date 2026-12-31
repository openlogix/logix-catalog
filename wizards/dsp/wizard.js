// ---------- The multiplier Wizard ----------

// The iCE40s with SB_MAC16 DSP blocks (the UltraPlus and the iCE5LP). The
// engine builds iCE40 designs without yosys's -dsp, so the code places the
// block itself.
var MAC16_DEVICES = ["up3k", "up5k", "u1k", "u2k", "u4k"];
// What yosys makes of a multiply on each family, by the cell it infers.
var DSP_CELLS = {
  ecp5: "MULT18X18D", gw1n: "MULT18X18", gw2a: "MULT18X18", artix7: "DSP48E1",
  spartan7: "DSP48E1", zynq7000: "DSP48E1"
};
// The smallest GW1N FPGAs have no DSP blocks.
var NO_DSP_DEVICES = ["GW1N-1", "GW1NZ-1"];

function dspCell(fpga) {
  return NO_DSP_DEVICES.indexOf(fpga.packer_device) >= 0 ? undefined : DSP_CELLS[fpga.family];
}

function hasMac16(context) {
  return context.fpga.family === "ice40" && MAC16_DEVICES.indexOf(context.fpga.nextpnr_device) >= 0;
}

class DspWizard extends Wizard {
  // Version 3 had one Numbers field for both numbers, and only A * B.
  upgrade(p, version, context) {
    if (version < 4) {
      // Its widths could be parameters of the module, which the module made now
      // doesn't have: made again, it would no longer fit where it's used.
      if ((p.width_a_mode || "hard_coded") !== "hard_coded" || (p.width_b_mode || "hard_coded") !== "hard_coded") {
        return { error: "This module's widths are parameters, which the Multiplier Wizard no longer makes. " +
          "Keep its code as it is, or add a new module with fixed widths." };
      }
      p.operation = "multiply";
      p.a_signed = p.b_signed = p.numbers === "signed" ? "yes" : "no";
      p.optimize = "balanced";
      p.handshake = false;
    }
    return p;
  }

  run(params, context) {
    var d = multiplierDesign(params, context);
    if (d.error) return d;
    return d.classic ? this.classic(params, context, d) : multiplierModule(params, context, d);
  }

  // A * B of two ports in one DSP block, with no handshake: the Wizard's
  // first module, whose code stays as it was for the projects that have it.
  classic(params, context, d) {
    var name = params.module_name;
    var wa = d.a.w, wb = d.b.w, wp = wa + wb;
    var signed = d.a.s;
    var mac = d.mac;
    var cell = d.cell;
    var s = signed ? " signed" : "";
    var L = Wizard.describe("Multiplier: P = A * B, " + (signed ? "signed" : "unsigned") + ", " + wa + " by " + wb +
      " bits.", [
      "P comes 2 clock cycles after A and B.",
      "A new multiply can start every cycle.",
      "While reset is 1, and for one cycle after, p is 0, as at power-up."
    ].concat(cell ? (mac ? [
      "On this FPGA the build doesn't put a multiply in a DSP block by itself.",
      "So the code places one."
    ] : [
      "The build puts the multiply and its registers in a DSP block of the FPGA."
    ]) : [
      "This FPGA has no DSP blocks the open source tools use.",
      "So the multiply is built in logic."
    ]));
    L.push("module " + name + " (");
    var p = [
      ["input", "wire", 1, "clk", "Works at its rising edge"],
      ["input", "wire", 1, "reset", "1: stop, p back to 0"],
      ["input", "wire" + s, wa, "a", "The first number"],
      ["input", "wire" + s, wb, "b", "The second number"],
      ["output", "wire" + s, wp, "p", "a * b, 2 cycles after them"]
    ];
    L = L.concat(Wizard.ports(p));
    L.push(");");
    var plain = function () {
      var G = [];
      // Verible pads the ranges of a run of regs to the widest.
      var msb = function (w) { return String(w - 1); };
      var hw = Math.max(msb(wa).length, msb(wb).length, msb(wp).length);
      var rg = function (w) {
        var hi = msb(w);
        while (hi.length < hw) hi = " " + hi;
        return "[" + hi + ":0] ";
      };
      var zero = function (w) { return w + (signed ? "'sd0" : "'d0"); };
      G.push("  reg" + s + " " + rg(wa) + "ra = " + zero(wa) + ";");
      G.push("  reg" + s + " " + rg(wb) + "rb = " + zero(wb) + ";");
      G.push("  reg" + s + " " + rg(wp) + "rp = " + zero(wp) + ";");
      // One short sentence per line (docs/wizards.md).
      G = G.concat(Wizard.comment("  ", [
        "ra and rb hold a and b, and rp their product.",
        "They're 0 at the start and while reset is 1.",
        "At each rising edge of clk, ra and rb take a and b, and rp takes ra * rb.",
        "So p comes 2 cycles after a and b."
      ].concat(signed ? ["signed makes * multiply them as signed numbers (two's complement)."] : [])
        .concat(cell && !mac ? ["The DSP blocks hold these registers."] : [])));
      G.push("  always @(posedge clk) begin");
      G.push("    if (reset) begin");
      G = G.concat(Wizard.alignAssignments(["      ra <= " + zero(wa) + ";", "      rb <= " + zero(wb) + ";",
        "      rp <= " + zero(wp) + ";"]));
      G.push("    end else begin");
      G = G.concat(Wizard.alignAssignments(["      ra <= a;", "      rb <= b;", "      rp <= ra * rb;"]));
      G.push("    end");
      G.push("  end");
      G.push("  assign p = rp;");
      return G;
    };
    if (mac) {
      var ext = function (n, w) {
        if (w === 16) return n;
        return signed ? "{{" + (16 - w) + "{" + n + "[" + (w - 1) + "]}}, " + n + "}" :
          "{" + Wizard.dec(0, 16 - w) + ", " + n + "}";
      };
      L = L.concat(Wizard.comment("  ", [
        "A build defines SYNTHESIZE and uses the DSP block.",
        "A simulation takes the plain code after `else."
      ]));
      L.push("`ifdef SYNTHESIZE");
      L.push("  wire [31:0] o;");
      if (wp < 32) L.push("  assign p = o[" + (wp - 1) + ":0];");
      else L.push("  assign p = o;");
      var sg = signed ? "1'b1" : "1'b0";
      // The product goes through the block's adders, adding 0, to its output
      // registers, which load 0 at a clock edge: a reset in step with clk
      // (docs/wizards.md). The block's own resets act at once.
      var prm = [
        ["A_REG", "1'b1"], ["B_REG", "1'b1"],
        ["TOPOUTPUT_SELECT", "2'b01"], ["TOPADDSUB_LOWERINPUT", "2'b10"], ["TOPADDSUB_UPPERINPUT", "1'b1"],
        ["BOTOUTPUT_SELECT", "2'b01"], ["BOTADDSUB_LOWERINPUT", "2'b10"], ["BOTADDSUB_UPPERINPUT", "1'b1"]
      ];
      // A_SIGNED and B_SIGNED are 0 unless set.
      if (signed) prm.push(["A_SIGNED", sg], ["B_SIGNED", sg]);
      var pw = 0;
      prm.forEach(function (x) { pw = Math.max(pw, x[0].length); });
      L = L.concat(Wizard.comment("  ", [
        "reset_d is reset one cycle late.",
        "While reset or reset_d is 1, clear is 1."
      ]));
      L.push("  reg  reset_d = 1'b0;");
      L.push("  wire clear = reset || reset_d;");
      L.push("  always @(posedge clk) reset_d <= reset;");
      L = L.concat(Wizard.comment("  ", [
        "The block keeps a and b in registers, and their product in another.",
        "That one's 32 bits are o" + (wp < 32 ? ", and p is its low " + wp + " bits." : ", and p."),
        "While clear is 1, it takes 0 at each rising edge of clk.",
        "So p is 0 for the cycle after reset too, as in the plain code.",
        "The a and b registers needn't be cleared then."
      ].concat(wa < 16 || wb < 16 ? [
        "a and b are widened to the block's 16 bits.",
        signed ? "Copies of their sign bit go in front ({n{x}} repeats x n times)." : "0s go in front."
      ] : [])));
      L.push("  SB_MAC16 #(");
      prm.forEach(function (x, i) {
        L.push("      ." + Wizard.pad(x[0], pw) + "(" + x[1] + ")" + (i < prm.length - 1 ? "," : ""));
      });
      L.push("  ) mac (");
      var con = [
        ["CLK", "clk"], ["CE", "1'b1"], ["A", ext("a", wa)], ["B", ext("b", wb)], ["C", "16'd0"],
        ["D", "16'd0"], ["AHOLD", "1'b0"], ["BHOLD", "1'b0"], ["CHOLD", "1'b0"], ["DHOLD", "1'b0"],
        ["IRSTTOP", "1'b0"], ["IRSTBOT", "1'b0"], ["ORSTTOP", "1'b0"], ["ORSTBOT", "1'b0"],
        ["OLOADTOP", "clear"], ["OLOADBOT", "clear"], ["ADDSUBTOP", "1'b0"], ["ADDSUBBOT", "1'b0"],
        ["OHOLDTOP", "1'b0"], ["OHOLDBOT", "1'b0"], ["CI", "1'b0"], ["ACCUMCI", "1'b0"],
        ["SIGNEXTIN", "1'b0"], ["O", "o"], ["CO", ""], ["ACCUMCO", ""], ["SIGNEXTOUT", ""]
      ];
      var cw = 0;
      con.forEach(function (x) { cw = Math.max(cw, x[0].length); });
      con.forEach(function (x, i) {
        L.push("      ." + Wizard.pad(x[0], cw) + "(" + x[1] + ")" + (i < con.length - 1 ? "," : ""));
      });
      L.push("  );");
      L.push("`else");
      L.push("  // In simulation, the same multiply in plain code.");
      L = L.concat(plain());
      L.push("`endif");
    } else {
      L = L.concat(plain());
    }
    L.push("endmodule");
    var out = {
      text: Wizard.verible(L), file: name + ".v",
      instantiation: Wizard.wiring(name, p),
      // The name suggested says its sizes: multiplier_16x16_signed.
      module_name: "multiplier_" + wa + "x" + wb + (signed ? "_signed" : ""),
      results: d.results,
      timing: timingRows(d)
    };
    if (d.warnings.length) out.warnings = d.warnings;
    return out;
  }
}

// The DSP blocks of the iCE40s that have them, by nextpnr's device.
var MAC16_COUNT = { up5k: 8, up3k: 4, u4k: 4, u2k: 4, u1k: 2 };

// ---------- Numbers and nets ----------

// Bits hi to lo of a net.
function bitsAt(net, hi, lo) { return net + "[" + hi + (hi === lo ? "" : ":" + lo) + "]"; }

// `net`, of `from` bits, made `to` bits wide: with copies of its sign bit
// when it's signed, else with 0s; or its low bits when `to` is fewer.
function widen(net, from, to, signed) {
  if (from === to) return net;
  if (from > to) return bitsAt(net, to - 1, 0);
  var n = to - from;
  if (!signed) return "{" + Wizard.dec(0, n) + ", " + net + "}";
  // The sign bit of bits hi to lo of a net is bit hi of the net.
  var part = /^(\w+)\[(\d+)(:\d+)?\]$/.exec(net);
  var sign = part ? part[1] + "[" + part[2] + "]" : from > 1 ? net + "[" + (from - 1) + "]" : net;
  return "{{" + n + "{" + sign + "}}, " + net + "}";
}

// The fewest bits that hold a whole number, with a sign bit when it's below 0.
function bitsOf(v) {
  var bits = 1;
  if (v < 0) while (-Math.pow(2, bits - 1) > v) bits++;
  else while (Math.pow(2, bits) <= v) bits++;
  return bits;
}

// ---------- What the values ask for ----------

// A, B or C from the form: { id, mode, w, s, v }, its bits, whether it's signed
// and, unless it's a port or a parameter without a default, its value; or
// { error }. `most` is the widest it can be.
function numberOf(params, id, most) {
  var up = id.toUpperCase(), n = { id: id, mode: params[id + "_mode"], w: params["width_" + id], s: params[id + "_signed"] === "yes" };
  n.port = n.mode === "port";
  n.param = n.mode === "optional" || n.mode === "required";
  if (n.mode === "hard_coded" || n.mode === "optional") {
    n.v = params[id];
    if (n.v !== Math.floor(n.v)) return { error: up + " must be a whole number." };
  }
  if (n.mode === "hard_coded") {
    // It has the bits it needs, and its sign.
    n.w = Math.max(bitsOf(n.v), 2);
    n.s = n.v < 0;
    return n;
  }
  if (!(n.w >= 2 && n.w <= most && n.w === Math.floor(n.w))) return { error: up + "'s width must be 2 to " + most + " bits." };
  n.lo = n.s ? -Math.pow(2, n.w - 1) : 0;
  n.hi = Math.pow(2, n.s ? n.w - 1 : n.w) - 1;
  if (n.mode === "optional") {
    if (n.v < n.lo || n.v > n.hi) {
      return { error: up + ", " + n.v + ", doesn't fit in " + n.w + (n.s ? " signed" : " unsigned") + " bits: they hold " + n.lo + " to " + n.hi + "." };
    }
    if (Math.abs(n.v) > 2147483647) {
      return { error: up + " as a parameter can be up to 2147483647. Choose a smaller number, or make it hard-coded." };
    }
  }
  return n;
}

// The module's design from the form's values: its sizes, how many DSP blocks
// it takes, its delay, its results and warnings; or { error }.
function multiplierDesign(params, context) {
  var bad = Wizard.badName("module name", params.module_name);
  if (bad) return { error: bad };
  var family = context.fpga.family, part = context.fpga.part_number;
  var mac = hasMac16(context);
  var d = { mac: mac, cell: mac ? "SB_MAC16" : dspCell(context.fpga), warnings: [] };
  // The widest numbers one block multiplies.
  var most = mac ? 16 : 18;
  d.op = params.operation;
  d.hasC = d.op === "multiply_add" || d.op === "multiply_subtract";
  d.acc = d.op === "accumulate";
  d.a = numberOf(params, "a", 32);
  d.b = numberOf(params, "b", 32);
  d.c = d.hasC ? numberOf(params, "c", 64) : null;
  var bad_n = [d.a, d.b, d.c].filter(function (n) { return n && n.error; })[0];
  if (bad_n) return bad_n;
  if (!d.a.port && !d.b.port) {
    return { error: "A and B are both fixed, so A × B never changes. Make at least one of them a port." };
  }
  if (d.a.v === 0 || d.b.v === 0) {
    return { error: (d.a.v === 0 ? "A" : "B") + " is 0, so A × B is always 0. Choose another number." };
  }
  d.any = d.a.s || d.b.s;
  // Whether C is subtracted: a hard-coded one below 0 is the other way round.
  d.sub = d.op === "multiply_subtract";
  if (d.c && d.c.mode === "hard_coded" && d.c.v < 0) {
    d.sub = !d.sub;
    d.c.v = -d.c.v;
    d.c.w = Math.max(bitsOf(d.c.v), 2);
    d.c.s = false;
  }
  // A multiply by a hard-coded power of 2 is only a shift: written as a
  // multiply in plain code, the build makes no hardware for it.
  d.shift = [d.a, d.b].filter(function (n) { return n.mode === "hard_coded" && n.v > 0 && Math.log2(n.v) % 1 === 0; })[0];
  if (d.shift) { d.mac = mac = false; d.cell = undefined; }
  // An unsigned number needs one bit more next to a signed one, which the
  // iCE40's blocks have and the others take from their 18.
  var fits = function (w, s) { return w <= (!mac && d.any && !s ? 17 : most); };
  var one = !!d.shift || (fits(d.a.w, d.a.s) && fits(d.b.w, d.b.s));
  // The product's bits, and p's.
  d.W = d.a.w + d.b.w;
  if (d.acc) {
    var t = params.accumulator_bits;
    if (!(t === Math.floor(t) && t >= d.W && t <= 80)) {
      return { error: "The accumulator must have " + d.W + " to 80 bits: A × B has " + d.W + "." };
    }
    d.PW = t;
  } else {
    d.PW = d.W;
  }
  // A subtraction can go below 0, so its result is signed.
  d.signedP = d.any || (d.hasC && (d.c.s || d.sub));
  if (d.hasC) {
    // One bit more than the wider of the product and C, where an unsigned one
    // next to a signed one needs a 0 in front.
    var mixed = d.any || d.c.s;
    d.PW = Math.max(d.W + (mixed && !d.any ? 1 : 0), d.c.w + (mixed && !d.c.s ? 1 : 0)) + 1;
  }
  // yosys before YosysHQ/yosys#6685 loses the high bits of a signed product
  // when it moves its register into a Xilinx DSP block, if the product needs
  // fewer bits than its register has. That takes a fixed number at a or b,
  // which the design that uses the module may connect: any signed module here
  // keeps the product's register out of the block.
  d.guard = d.cell === "DSP48E1" && d.any;
  // The bits a multiply is split at, when one block isn't enough.
  d.k = mac ? 16 : 17;
  d.partsA = one || d.a.w <= d.k ? 1 : 2;
  d.partsB = one || d.b.w <= d.k ? 1 : 2;
  d.parts = d.partsA * d.partsB;
  d.reuse = params.optimize === "utilization" && d.parts > 1;
  d.level = { latency: 0, balanced: 1, clock_speed: 2 }[params.optimize === "utilization" ? "balanced" : params.optimize];
  // Optimize for Utilization always has the handshake, and its form no switch for it:
  // a block used in steps must know when to start.
  d.handshake = params.optimize === "utilization" || params.handshake === true;
  d.classic = d.op === "multiply" && d.a.port && d.b.port && !d.handshake && d.parts === 1 && d.level < 2 && d.a.s === d.b.s && !d.guard;
  timing(d);
  d.blocks = !d.cell ? 0 : d.reuse ? 1 : d.parts;
  var have = mac ? MAC16_COUNT[context.fpga.nextpnr_device] : null;
  if (!d.cell && !d.shift) {
    d.warnings.push(family === "gw5a" ?
      "The open source tools don't put a multiply in the GW5A's DSP blocks yet: it's built " +
        "in logic, which takes many LUTs." :
      "The " + part + " has no DSP blocks: the multiply is built in " +
        "logic, which takes many LUTs.");
  }
  if (have && d.blocks > have) d.warnings.push("It needs " + d.blocks + " DSP blocks, and the " + part + " has " + have + ".");
  d.results = [];
  d.results.push({ id: "product_bits", label: d.op === "multiply" ? "Product" : "Result",
    value: d.PW, unit: d.signedP ? "bits, signed" : "bits, unsigned" });
  d.results.push({ id: "latency", label: "Latency", value: d.latency, unit: "clock cycles" });
  d.results.push({ id: "interval", label: "New multiply every", value: d.reuse ? d.parts : 1, unit: d.reuse ? "clock cycles" : "clock cycle" });
  if (d.cell || d.shift) d.results.push({ id: "blocks", label: "DSP blocks", value: d.blocks, unit: have && !d.shift ? "of " + have : undefined });
  d.results.push({ id: "cell", label: "Built in", value: d.cell || "logic", emphasize: !d.cell && !d.shift });
  return d;
}

// The clock cycles each step of the module takes, the first at 1: `product`
// is when the blocks' products are in their registers, `latency` when p is.
function timing(d) {
  if (d.reuse) {
    // One more step on the iCE40 corrects the block's unsigned parts for signed
    // numbers.
    d.fix = d.mac && d.any;
    d.latency = d.parts + (d.fix ? 5 : 4);
    return;
  }
  d.fast = d.level === 2;
  d.product = d.fast ? 3 : 2;
  d.wide = d.parts > 1;
  // A step of its own before the sum: the middle parts together, and C.
  d.mid = d.wide && d.level > 0 && (d.parts === 4 || d.hasC);
  var longest = Math.max(d.wide ? d.PW - d.k : 0, d.acc ? d.PW : 0, d.mid && d.hasC ? d.PW : 0);
  // The fastest clock adds more than 32 bits in two steps, low half first.
  d.split = d.level === 2 && longest > 32;
  // The product straight in p, with no sum after it.
  d.direct = !d.wide && d.op === "multiply";
  var n = d.product + (d.mid ? 1 : 0);
  if (d.level === 0 && !d.direct) n += 1;
  else n += (d.wide ? 1 : 0) + (d.acc ? 1 : 0) + (!d.wide && d.hasC ? 1 : 0);
  d.latency = n + (d.split ? 1 : 0);
}

// The module's timing, for people: a row per signal, a value per clock cycle.
// #1 is the first multiply's numbers or result. Inputs are taken at the clock
// edge that ends their cycle.
function timingRows(d) {
  var every = d.reuse ? d.parts : 1, n, i, k;
  // When each multiply's numbers are taken: with the handshake, two as soon as
  // they can be, and, when it's always free, a third after a pause.
  var taken = [];
  if (!d.handshake) for (i = 0; i < d.latency + 3; i++) taken.push(i);
  else taken = d.reuse ? [0, every] : [0, 1, 3];
  n = d.handshake ? taken[taken.length - 1] + d.latency + 2 : taken.length;
  var row = function (signal, f) {
    var values = [];
    for (i = 0; i < n; i++) values.push(f(i));
    return { signal: signal, values: values };
  };
  // The multiply offered at a cycle, from 1, or 0: the producer keeps its
  // numbers until they're taken.
  var offered = function (c) {
    for (k = 0; k < taken.length; k++) if (c <= taken[k]) return c === taken[k] || (d.reuse && c > taken[k - 1]) ? k + 1 : 0;
    return 0;
  };
  // The last result out by a cycle.
  var out = function (c) {
    var last = 0;
    for (k = 0; k < taken.length; k++) if (c >= taken[k] + d.latency) last = k + 1;
    return last;
  };
  var bit = function (on) { return on ? "1" : "0"; };
  var ids = [d.a, d.b, d.c].filter(function (x) { return x && x.port; }).map(function (x) { return x.id; });
  var rows = [];
  if (d.handshake) rows.push(row("valid", function (c) { return bit(offered(c)); }));
  if (d.reuse) {
    rows.push(row("ready", function (c) {
      return bit(!taken.some(function (t) { return c > t && c < t + every; }));
    }));
  }
  if (d.acc) rows.push(row("clear", function (c) { return bit(offered(c) === 1); }));
  rows.push(row(ids.join(", "), function (c) { return offered(c) ? "#" + offered(c) : ""; }));
  rows.push(row("p", function (c) { return out(c) ? (d.acc ? "\u03a3" : "#") + out(c) : ""; }));
  if (d.handshake) rows.push(row("p_valid", function (c) { return bit(taken.indexOf(c - d.latency) >= 0); }));
  return rows;
}

// ---------- The module ----------

// The iCE40's DSP block, `n` of them when n > 1, each multiplying 16 bits of x
// by 16 of y. o is `out`; `more` adds connections and parameters.
function mac16(d, n, o) {
  var all = n > 1, at = function (net, w) { return all ? net + "[" + w + "*i+:" + w + "]" : net; };
  var sel = [
    ["A_REG", "1'b1"], ["B_REG", "1'b1"],
    ["TOPOUTPUT_SELECT", "2'b01"], ["TOPADDSUB_LOWERINPUT", "2'b10"], ["TOPADDSUB_UPPERINPUT", "1'b1"],
    ["BOTOUTPUT_SELECT", "2'b01"], ["BOTADDSUB_LOWERINPUT", "2'b10"], ["BOTADDSUB_UPPERINPUT", "1'b1"]
  ];
  if (o.fast) sel.push(["TOP_8x8_MULT_REG", "1'b1"], ["BOT_8x8_MULT_REG", "1'b1"], ["PIPELINE_16x16_MULT_REG1", "1'b1"]);
  if (o.xSigned) sel.push(["A_SIGNED", o.xSigned]);
  if (o.ySigned) sel.push(["B_SIGNED", o.ySigned]);
  var hold = o.hold || "1'b0", clear = o.clear || "1'b0";
  var con = [
    ["CLK", "clk"], ["CE", "1'b1"], ["A", at(o.x, 16)], ["B", at(o.y, 16)], ["C", "16'd0"],
    ["D", "16'd0"], ["AHOLD", "1'b0"], ["BHOLD", "1'b0"], ["CHOLD", "1'b0"], ["DHOLD", "1'b0"],
    ["IRSTTOP", "1'b0"], ["IRSTBOT", "1'b0"], ["ORSTTOP", "1'b0"], ["ORSTBOT", "1'b0"],
    ["OLOADTOP", clear], ["OLOADBOT", clear], ["ADDSUBTOP", "1'b0"], ["ADDSUBBOT", "1'b0"],
    ["OHOLDTOP", hold], ["OHOLDBOT", hold], ["CI", "1'b0"], ["ACCUMCI", "1'b0"],
    ["SIGNEXTIN", "1'b0"], ["O", at(o.out, 32)], ["CO", ""], ["ACCUMCO", ""], ["SIGNEXTOUT", ""]
  ];
  if (!all) return cellLines("SB_MAC16", "mac", sel, con);
  return ["  genvar i;", "  for (i = 0; i < " + n + "; i = i + 1) begin : g_mac"]
    .concat(cellLines("SB_MAC16", "mac", sel, con, "    "), ["  end"]);
}

// A declaration of a register that starts at 0, or of a wire.
function regDecl(w, name, signed) {
  return "  reg " + (signed ? "signed " : "") + rangeOf(w) + name + " = " + (w === 1 ? "1'b0" : zeroOf(w)) + ";";
}
function wireDecl(w, name, value, signed) {
  return "  wire " + (signed ? "signed " : "") + rangeOf(w) + name + (value === undefined ? "" : " = " + value) + ";";
}

// "always @(posedge clk)" with its lines, which run only when `when` holds.
function clocked(lines) {
  if (!lines.length) return [];
  return ["  always @(posedge clk) begin"].concat(lines.map(function (l) { return "    " + l; }), ["  end"]);
}

// The module's text, laid out as Verible does: as Wizard.verible(), and with
// wires and registers next to each other in columns of their own.
function layout(lines) {
  var out = Wizard.verible(lines).replace(/\n$/, "").split("\n");
  var re = /^(\s*)((?:reg|wire)(?: signed)?) \[ *([^\]:]+):0\] (.*)$/;
  for (var i = 0; i < out.length; i++) {
    if (!/^\s*(reg|wire)\b/.test(out[i])) continue;
    var run = [], all = true, j = i;
    for (; j < out.length && /^\s*(reg|wire|\/\/)/.test(out[j]); j++) {
      if (/^\s*\/\//.test(out[j])) continue;
      var m = re.exec(out[j]);
      if (m) run.push([j, m]); else all = false;
    }
    if (all) {
      var kind = Math.max.apply(null, run.map(function (x) { return x[1][2].length; }));
      var msb = Math.max.apply(null, run.map(function (x) { return x[1][3].length; }));
      run.forEach(function (x) {
        var m = x[1];
        while (m[2].length < kind) m[2] += " ";
        while (m[3].length < msb) m[3] = " " + m[3];
        out[x[0]] = m[1] + m[2] + " [" + m[3] + ":0] " + m[4];
      });
    }
    i = j - 1;
  }
  var text = [];
  out.forEach(function (line) {
    // Widths by parameter: (WIDTH_A + 16)'(a).
    line = line.replace(/\(([\w+]+)\)'\(/g, function (all, w) { return "(" + w.replace(/\+/g, " + ") + ")'("; });
    // A sum goes on one line when it fits.
    var last = text[text.length - 1];
    if (last && / [+:]$/.test(last) && !/^\s*\/\//.test(last) && (last + " " + line.trim()).length <= 80) {
      text[text.length - 1] = last + " " + line.trim();
    } else {
      // A statement too long for its line goes under its if.
      var m = line.length > 80 ? /^(\s*)(if \([^()]*\)) (p <= .*)$/.exec(line) : null;
      if (m) text.push(m[1] + m[2], m[1] + "  " + m[3]); else text.push(line);
    }
  });
  return text.join("\n") + "\n";
}

function multiplierModule(params, context, d) {
  var name = params.module_name;
  var numbers = [d.a, d.b].concat(d.hasC ? [d.c] : []);
  var byParam = numbers.some(function (n) { return n.param; });
  var list = numbers.map(function (n) {
    var what = n === d.a ? "which multiplies b" : n === d.b ? "which multiplies a" : "the number " + (d.sub ? "subtracted" : "added");
    // The instantiation's example for a required one is small, so it fits.
    return param(n.param ? n.mode : "hard_coded", n.id.toUpperCase(), n.v, n.w === 2 && n.s ? 1 : 3, what,
      n.hi <= 2147483647 ? n.lo + " to " + n.hi : n.s ? "a whole number" : "0 or more");
  });
  // What stands for each number in the text: its port, parameter or value.
  var text = function (n) { return n.port ? n.id : n.param ? n.id.toUpperCase() : String(n.v); };
  var formula = text(d.a) + " * " + text(d.b) + (d.hasC ? (d.sub ? " - " : " + ") + text(d.c) : "");
  var both = d.a.port && d.b.port;
  var first = d.acc ? "Multiply-accumulator: p is the running total of " + formula + "." :
    "Multiplier: p = " + formula + (both ? ", " + d.a.w + " by " + d.b.w + " bits" : "") + ".";
  // The numbers of a multiply that come from outside.
  var pair = both ? "a and b" : d.a.port ? "a" : "b", are = both ? "are" : "is";

  // ----- Its description -----
  var pts = [];
  var inputs = numbers.filter(function (n) { return n.port; });
  [true, false].forEach(function (signed) {
    var ids = inputs.filter(function (n) { return n.s === signed; }).map(function (n) { return n.id; });
    if (ids.length) {
      pts.push((ids.length === 3 ? "a, b and c" : ids.join(" and ")) + (ids.length > 1 ? " are " : " is ") + (signed ? "signed" : "unsigned") + ".");
    }
  });
  if (d.signedP && !inputs.some(function (n) { return n.s; })) pts.push("p is signed: a result can be below 0.");
  pts.push("p comes " + d.latency + " clock cycles after its " + pair + ".");
  if (d.reuse) pts.push("One DSP block does it in " + d.parts + " steps, so a multiply can start every " + d.parts + " cycles.");
  else if (d.handshake) pts.push("A new multiply can start every cycle.");
  else pts.push("A new multiply starts every cycle.");
  if (d.handshake) {
    if (d.reuse) {
      pts.push(pair + " " + are + " taken at each clock edge where valid and ready are both 1.");
      pts.push("While ready is 0, keep valid" + (both ? ", a and b" : " and " + pair) + " as they are.");
    } else pts.push(pair + " " + are + " taken at each clock edge where valid is 1.");
  }
  if (d.handshake) pts.push("p_valid is 1 for a cycle with each result, and p keeps it until the next.");
  if (d.acc) {
    pts.push("clear, 1 with " + pair + ", starts a new total: p is then this product alone.");
    pts.push("A total too large for p's " + d.PW + " bits goes around, as a counter does.");
  }
  pts.push("reset drops the multiplies under way, and p is 0 until the next result.");
  if (d.shift) pts.push("Multiplying by " + d.shift.v + " is only a shift, so it needs no DSP block.");
  else if (!d.cell) pts.push("This FPGA has no DSP blocks the open source tools use: it's built in logic.");
  var L = Wizard.describe(first, pts.concat(paramPoints(list)));

  // ----- Its ports -----
  var head = [];
  L = L.concat(paramHeader(name, list));
  var sg = function (s) { return "wire" + (s ? " signed" : ""); };
  var ports = [
    ["input", "wire", 1, "clk", "Rising edge"],
    ["input", "wire", 1, "reset", "1: stop, p back to 0"]
  ];
  // With a handshake, the sides that give the numbers and take the results.
  if (d.handshake) ports.push("Producer");
  if (d.handshake) ports.push(["input", "wire", 1, "valid", "1: " + pair + " " + are + " here"]);
  if (d.reuse) ports.push(["output", "wire", 1, "ready", "1: can take " + pair]);
  if (d.acc) ports.push(["input", "wire", 1, "clear", "1: start a new total"]);
  if (d.a.port) ports.push(["input", sg(d.a.s), d.a.w, "a", both ? "The first number" : "The number"]);
  if (d.b.port) ports.push(["input", sg(d.b.s), d.b.w, "b", both ? "The second number" : "The number"]);
  if (d.hasC && d.c.port) ports.push(["input", sg(d.c.s), d.c.w, "c", d.sub ? "Number to subtract" : "The number to add"]);
  if (d.handshake) ports.push("Consumer");
  // On iCE40 p may be the block's own register.
  var inBlock = d.direct && !d.reuse && d.mac;
  ports.push(["output", inBlock ? sg(d.signedP) : "reg" + (d.signedP ? " signed" : ""), d.PW,
    inBlock ? "p" : "p = " + Wizard.dec(0, d.PW), d.acc ? "The total" : "The result"]);
  if (d.handshake) ports.push(["output", "reg", 1, "p_valid = 1'b0", "1: p has a result"]);
  L = L.concat(Wizard.ports(ports));
  L.push(");");

  // ----- The numbers that aren't ports -----
  numbers.forEach(function (n) {
    if (n.port || (n === d.c && !n.param)) return;
    var up = n.id.toUpperCase();
    if (n.param) {
      var cond = [];
      if (n.lo > -2147483648) cond.push(up + " < " + n.lo);
      if (n.hi < 2147483647) cond.push(up + " > " + n.hi);
      if (cond.length) {
        L.push("  // " + (n === d.a ? "An A" : "A " + up) + " that doesn't fit in its " + n.w + " bits stops the build.");
        L = L.concat(buildCheck(n.id, cond.join(" || "), up + " doesn't fit in " + n.w + " bits."));
      }
    }
    L.push(wireDecl(n.w, n.id, n.param ? n.w + "'(" + up + ")" : (n.v < 0 ? "-" + n.w + "'sd" + -n.v : Wizard.dec(n.v, n.w)), n.s));
  });

  L = L.concat(d.reuse ? reusedBody(d) : pipelineBody(d, inBlock));
  L.push("endmodule");

  // ----- Its use -----
  var verb = { multiply: "multiplier", multiply_add: "multiply_add", multiply_subtract: "multiply_subtract", accumulate: "accumulator" }[d.op];
  // The name suggested says its sizes, or the number it multiplies by.
  var named = function (n) { return n.port ? n.w + "bit" : (n.v < 0 ? "minus_" : "") + Math.abs(n.v); };
  var size = d.a.param || d.b.param ? "" : both ? "_" + d.a.w + "x" + d.b.w : "_" + named(d.a) + "_by_" + named(d.b);
  var out = {
    text: layout(L), file: name + (byParam ? ".sv" : ".v"),
    instantiation: Wizard.wiring(name, ports, null, null, paramOverrides(list)),
    module_name: verb + size + (d.any ? "_signed" : ""),
    results: d.results,
      timing: timingRows(d)
  };
  if (d.warnings.length) out.warnings = d.warnings;
  return out;
}

// C as it's added: a net or a constant of `w` bits, and "+" or "-".
function addend(d, net, w) {
  return {
    text: d.c.mode === "hard_coded" ? Wizard.dec(d.c.v, w) : widen(net, d.c.w, w, d.c.s),
    sign: d.sub ? "-" : "+"
  };
}

// The registers after a Xilinx module's products (see d.guard), one per bit:
// yosys leaves these out of the DSP block. `list` has each one's name, width
// and product; one with `when` is 0 at a reset and takes a product only then.
function bitRegisters(list, signed) {
  var L = Wizard.comment("  ", [
    "A register per bit keeps these out of the DSP block.",
    "Some versions of yosys lose a product's high bits when they move them there."
  ]);
  list.forEach(function (q) {
    L.push("  wire " + (signed ? "signed " : "") + rangeOf(q.w) + q.n + "_0 = " + q.text + ";");
  });
  L.push("  genvar n;");
  list.forEach(function (q) {
    if (q.when) {
      L.push("  for (n = 0; n < " + q.w + "; n = n + 1) begin : g_" + q.n,
        "    always @(posedge clk)", "      if (reset) " + q.n + "[n] <= 1'b0;",
        "      else if (" + q.when + ") " + q.n + "[n] <= " + q.n + "_0[n];", "  end");
      return;
    }
    L.push("  for (n = 0; n < " + q.w + "; n = n + 1) begin : g_" + q.n,
      "    always @(posedge clk) " + q.n + "[n] <= " + q.n + "_0[n];", "  end");
  });
  return L;
}

// The module whose multiply starts at any cycle: a pipeline of registers, each
// step's results in the next step's registers.
function pipelineBody(d, inBlock) {
  var L = [], pre = [], S = [], ctl = [], fin = [], k = d.k, any = d.any, PW = d.PW;
  var N = d.latency;
  // p's register is written on its own, not with what reset clears.
  var ownP = inBlock || (d.guard && d.direct && !d.fast);
  var note = function (list, ind) { S = S.concat(Wizard.comment(ind || "", list)); };
  // on[i]: the numbers taken i + 1 cycles ago are here.
  L = L.concat(Wizard.comment("  ", [
    "on follows the numbers through the steps, a bit per step.",
    "A 1 in its last bit says that p's next value is ready."
  ]));
  L.push(regDecl(N - 1, "on"));
  var go = d.handshake ? "valid" : "1'b1";
  ctl.push("on <= " + (N > 2 ? "{" + (N > 3 ? bitsAt("on", N - 3, 0) : "on[0]") + ", " + go + "}" : go) + ";");
  var onAt = function (i) { return N === 2 ? "on" : "on[" + (i - 1) + "]"; };
  if (d.acc) {
    L = L.concat(Wizard.comment("  ", ["clr follows on, with clear."]));
    L.push(regDecl(N - 1, "clr"));
    S.push("clr <= " + (N > 2 ? "{" + (N > 3 ? bitsAt("clr", N - 3, 0) : "clr[0]") + ", clear}" : "clear") + ";");
  }
  var clrAt = function (i) { return N === 2 ? "clr" : "clr[" + (i - 1) + "]"; };

  // ----- The products -----
  // Each number in one part, or in two: its low k bits, unsigned, and the
  // rest, with its sign.
  var split = function (net, w, parts, s) {
    if (parts === 1) return [{ n: net, src: net, w: w, s: s }];
    return [{ n: net + "_lo", src: bitsAt(net, k - 1, 0), w: k, s: false }, { n: net + "_hi", src: bitsAt(net, w - 1, k), w: w - k, s: s }];
  };
  var A = split("a", d.a.w, d.partsA, d.a.s), B = split("b", d.b.w, d.partsB, d.b.s);
  var prods = [];
  B.forEach(function (y, j) {
    A.forEach(function (x, i) {
      prods.push({ x: x, y: y, at: i + j, w: x.w + y.w, s: x.s || y.s,
        n: d.wide ? (d.partsA > 1 ? (i ? "h" : "l") : "l") + (d.partsB > 1 ? (j ? "h" : "l") : "l") : "m" });
    });
  });
  // The registers of a number, or part of one, for a multiply in plain code: a
  // signed multiply takes an unsigned one with a 0 in front.
  var regW = function (f) { return f.w + (any && !f.s ? 1 : 0); };
  var plain = [], data = [], pdecl = [];
  A.concat(B).forEach(function (f) {
    // A number that isn't a port needs no register.
    if (!(A.indexOf(f) >= 0 ? d.a : d.b).port) {
      pdecl.push(wireDecl(regW(f), "r" + f.n, widen(f.src, f.w, regW(f), f.s), any));
      return;
    }
    pdecl.push(regDecl(regW(f), "r" + f.n, any));
    data.push("r" + f.n + " <= " + widen(f.src, f.w, regW(f), f.s) + ";");
  });
  var fac = function (f) { return "r" + f.n; };
  var times = function (q) { return fac(q.x) + " * " + fac(q.y); };
  // The first register of a product.
  var bitRegs = [];
  var store = function (net, q) {
    if (d.guard) bitRegs.push({ n: net, w: q.pw, text: times(q) });
    else data.push(net + " <= " + times(q) + ";");
  };
  // A product in plain code has the bits its registers can give.
  prods.forEach(function (q) { q.pw = q.w; });
  var pre1 = d.fast ? "_1" : "";
  if (d.direct) {
    // p is the product's register.
    var from = prods[0];
    if (d.fast) {
      pdecl.push(regDecl(from.pw, "m_1", any));
      store("m_1", from);
    }
    var val = d.fast ? "m_1" : times(from);
    if (inBlock) pdecl.push("  reg " + (any ? "signed " : "") + rangeOf(PW) + "rp = " + zeroOf(PW) + ";");
    // p itself may be the register kept out of a Xilinx block.
    if (ownP && !inBlock) bitRegs.push({ n: "p", w: PW, text: val, when: onAt(N - 1) });
    else fin.push((inBlock ? "rp" : "p") + " <= " + val + ";");
  } else {
    prods.forEach(function (q) {
      if (d.fast) {
        pdecl.push(regDecl(q.pw, q.n + "_1", any));
        store(q.n + "_1", q);
      }
      pdecl.push(regDecl(q.pw, "r" + q.n, any));
      if (d.fast) data.push("r" + q.n + " <= " + q.n + "_1;");
      else store("r" + q.n, q);
      L.push(wireDecl(q.pw, q.n));
    });
  }

  // ----- The sums -----
  // Everything after the products is in unsigned arithmetic of p's width: two's
  // complement makes it right for signed numbers too, once they're widened.
  var hasC = d.hasC, cs = [], c = null;
  // c, delayed until the products are there.
  var delayC = function (cycles) {
    if (!d.c.port) return "c";
    for (var i = 1; i <= cycles; i++) {
      L.push(regDecl(d.c.w, "c_" + i));
      S.push("c_" + i + " <= " + (i === 1 ? "c" : "c_" + (i - 1)) + ";");
    }
    return "c_" + cycles;
  };
  var by = {};
  prods.forEach(function (q) { by[q.at === 1 ? "m" + q.n : q.n] = q; });
  var total = function (when) { return "(" + when + " ? " + Wizard.dec(0, d.PW) + " : p)"; };
  if (!d.direct) {
    var m = prods[0], mids = prods.filter(function (q) { return q.at === 1; });
    var ext = function (q, w) { return widen(q.n, q.pw, w, q.s); };
    var baseW = d.parts === 4 ? prods[0].pw + prods[3].pw : m.pw;
    var base = d.parts === 4 ? "{hh, ll}" : m.n;
    var baseSigned = d.parts === 4 ? any : m.s;
    var wideBase = function (w) {
      if (d.parts !== 4) return widen(base, baseW, w, baseSigned);
      if (w === baseW) return base;
      return "{" + widen("hh", prods[3].pw, w - prods[0].pw, prods[3].s) + ", ll}";
    };
    var top = d.PW - k;
    if (!d.wide) {
      // One product, then the sum.
      if (hasC) {
        c = addend(d, delayC(d.product), PW);
        fin.push("p <= " + ext(m, PW) + " " + c.sign + " " + c.text + ";");
      } else if (!d.acc) {
        fin.push("p <= " + ext(m, PW) + ";");
      } else if (!d.split) {
        fin.push("p <= " + total(clrAt(N - 1)) + " + " + ext(m, PW) + ";");
      } else splitAcc("m_x", ext(m, PW), true);
    } else if (d.level === 0) {
      // All of it in one step.
      var terms = "{" + mids.map(function (q) { return ext(q, top); }).join(" + ") + ", " + Wizard.dec(0, k) + "}";
      L = L.concat(Wizard.comment("  ", ["The products of the parts, put together."]));
      L.push(wireDecl(top, "mid", mids.map(function (q) { return ext(q, top); }).join(" + ")));
      L.push(wireDecl(PW, "product", wideBase(PW) + " + {mid, " + Wizard.dec(0, k) + "}"));
      if (hasC) { c = addend(d, delayC(d.product), PW); fin.push("p <= product " + c.sign + " " + c.text + ";"); }
      else if (d.acc) fin.push("p <= " + total(clrAt(N - 1)) + " + product;");
      else fin.push("p <= product;");
    } else wideSteps();
  }

  // p's sum in two steps, the low half first: total_lo has the low half, a
  // cycle before p does. `at` is the sum's text, `ready` when it's whole.
  function splitAcc(net, text) {
    var h = Math.ceil(d.PW / 2), hw = d.PW - h;
    L = L.concat(Wizard.comment("  ", [
      "The total is added in two steps, its low " + h + " bits first, for a faster clock.",
      "total_lo has the low bits a cycle before p, with the carry in front."
    ]));
    L.push(wireDecl(d.PW, net, text));
    L.push(regDecl(h + 1, "total_lo"));
    L.push(regDecl(hw, "add_hi"));
    S.push("add_hi <= " + bitsAt(net, d.PW - 1, h) + ";");
    splitAccEnd(h, hw, bitsAt(net, h - 1, 0), "add_hi");
  }
  function splitAccEnd(h, hw, lo, hi) {
    d.lowBits = h;
    ctl.push("if (" + onAt(N - 2) + ") begin");
    ctl.push("  total_lo <= {1'b0, " + clrAt(N - 2) + " ? " + Wizard.dec(0, h) + " : " + bitsAt("total_lo", h - 1, 0) + "} +");
    ctl.push("      {1'b0, " + lo + "};");
    ctl.push("end");
    fin.push("p[" + (h - 1) + ":0] <= " + bitsAt("total_lo", h - 1, 0) + ";");
    fin.push("p[" + (d.PW - 1) + ":" + h + "] <= (" + clrAt(N - 1) + " ? " + Wizard.dec(0, hw) + " : " + bitsAt("p", d.PW - 1, h) + ") + " + hi + " +");
    fin.push("    " + widen("total_lo[" + h + "]", 1, hw, false) + ";");
  }

  // Two or four products, in steps of their own.
  function wideSteps() {
    var midText, x, xw = PW, e = d.product;
    if (d.mid) {
      // The first sums: the middle products together, and C.
      var mw = Math.min(top, Math.max.apply(null, mids.map(function (q) { return q.pw; })) + (mids.length > 1 ? 2 : 0));
      var midS = mids.some(function (q) { return q.s; });
      if (!midS && mids.length > 1) mw = Math.min(top, mw - 1);
      L.push(regDecl(mw, "mid"));
      S.push("mid <= " + mids.map(function (q) { return ext(q, mw); }).join(" + ") + ";");
      midText = widen("mid", mw, top, midS);
      if (!hasC) {
        // Only as many bits as the products have.
        xw = d.parts === 4 ? Math.min(PW, baseW) : m.pw;
      }
      if (hasC && d.split) return splitSteps(e, midText, true);
      L.push(regDecl(xw, "x"));
      if (hasC) { c = addend(d, delayC(e), PW); S.push("x <= " + wideBase(PW) + " " + c.sign + " " + c.text + ";"); }
      else S.push("x <= " + (xw === baseW ? base : wideBase(xw)) + ";");
      x = widen("x", xw, PW, baseSigned);
      if (d.split) return splitSteps(e, midText, false, "x", xw);
    } else {
      midText = ext(mids[0], top);
      x = wideBase(PW);
      if (d.split) return splitSteps(e, midText, false, null, baseW);
    }
    var sum = x + " + {" + midText + ", " + Wizard.dec(0, k) + "}";
    if (d.acc) {
      L.push(regDecl(PW, "product"));
      S.push("product <= " + sum + ";");
      fin.push("p <= " + total(clrAt(N - 1)) + " + product;");
    } else fin.push("p <= " + sum + ";");
  }

  // The same with each sum in two steps, its low half first.
  function splitSteps(e, midText, addC, xnet, xw) {
    var h = d.acc || addC ? Math.max(Math.ceil(d.PW / 2), k + 4) : k + Math.ceil(top / 2), hw = d.PW - h;
    L = L.concat(Wizard.comment("  ", [
      "Each long sum is made in two steps, for a faster clock.",
      "Its low " + h + " bits (_lo) come first, with their carry in front.",
      "Its other bits (_hi) come a cycle later, and add that carry."
    ]));
    L.push(wireDecl(top, "mid_x", midText));
    var xlo, xhi;
    if (addC) {
      L.push(wireDecl(PW, "base", wideBase(PW)));
      var cn = delayC(e), full = addend(d, cn, PW);
      L.push(wireDecl(PW, "c_x", full.text));
      L.push(regDecl(h + 1, "x_lo"), regDecl(hw, "base_hi"), regDecl(hw, "c_hi"), regDecl(hw, "x_hi"));
      S.push("x_lo <= {1'b0, " + bitsAt("base", h - 1, 0) + "} " + full.sign + " {1'b0, " + bitsAt("c_x", h - 1, 0) + "};");
      S.push("base_hi <= " + bitsAt("base", d.PW - 1, h) + ";", "c_hi <= " + bitsAt("c_x", d.PW - 1, h) + ";");
      S.push("x_hi <= base_hi " + full.sign + " c_hi " + full.sign + " " + widen("x_lo[" + h + "]", 1, hw, false) + ";");
      xlo = "x_lo"; xhi = "x_hi";
    } else {
      L.push(wireDecl(PW, "x_x", xnet ? widen(xnet, xw, PW, baseSigned) : wideBase(PW)));
      L.push(regDecl(hw, "x_hi"));
      S.push("x_hi <= " + bitsAt("x_x", d.PW - 1, h) + ";");
      xlo = "x_x"; xhi = "x_hi";
    }
    L.push(regDecl(h + 1, "s_lo"), regDecl(hw, "mid_hi"));
    S.push("mid_hi <= " + bitsAt("mid_x", top - 1, h - k) + ";");
    S.push("s_lo[" + (k - 1) + ":0] <= " + bitsAt(xlo, k - 1, 0) + ";");
    S.push("s_lo[" + h + ":" + k + "] <= {1'b0, " + bitsAt(xlo, h - 1, k) + "} + {1'b0, " + bitsAt("mid_x", h - k - 1, 0) + "};");
    var hi = xhi + " + mid_hi + " + widen("s_lo[" + h + "]", 1, hw, false);
    if (d.acc) {
      L.push(regDecl(h + 1, "total_lo"), regDecl(hw, "s_hi"));
      S.push("s_hi <= " + hi + ";");
      splitAccEnd(h, hw, bitsAt("s_lo", h - 1, 0), "s_hi");
    } else {
      fin.push("p[" + (h - 1) + ":0] <= " + bitsAt("s_lo", h - 1, 0) + ";");
      fin.push("p[" + (d.PW - 1) + ":" + h + "] <= " + hi + ";");
    }
  }

  // ----- Put together -----
  var products = [];
  var plainCode = pdecl.concat(clocked(data), d.guard ? bitRegisters(bitRegs, any) : []);
  if (!d.direct) prods.forEach(function (q) { plainCode.push("  assign " + q.n + " = r" + q.n + ";"); });
  var blockDecl = [];
  if (d.wide) {
    products = products.concat(Wizard.comment("  ", [
      "One DSP block multiplies up to " + k + " by " + k + " bits, so the numbers are in parts.",
      "_lo is the low " + k + " bits, and _hi the rest."
    ].concat(d.parts === 4 ? ["ll, hl, lh and hh are the products of the parts.", "The first letter is a's part, and the second b's: l for low, h for high."] :
      [d.partsA > 1 ? "ll and hl are the products of a's two parts and b." : "ll and lh are the products of a and b's two parts."])));
  }
  if (d.mac) {
    var one = prods.length === 1;
    var cat = function (key) {
      return prods.slice().reverse().map(function (q) { var f = q[key]; return widen(f.src, f.w, 16, f.s); });
    };
    var signs = function (key) {
      if (!prods.some(function (q) { return q[key].s; })) return "";
      return one ? "1'b1" : prods.map(function (q) { return q[key].s ? "1" : "0"; }).reverse().join("");
    };
    // Which blocks have a signed part: all of them, or those with a high part.
    var signOf = function (bits) {
      return bits === "" || one ? bits : !/0/.test(bits) ? "1'b1" : bits === "1010" ? "i % 2 == 1" : bits === "1100" ? "i >= 2" : "i == 1";
    };
    var xs = signs("x"), ys = signs("y"), rows = [];
    if (one) {
      rows.push("  wire [31:0] o;");
      if (d.direct) rows.push("  assign p = " + (PW === 32 ? "o" : bitsAt("o", PW - 1, 0)) + ";");
      else rows.push("  assign m = " + widen("o", 32, prods[0].pw, false) + ";");
    } else {
      var bus = function (nm, key) {
        var items = cat(key), head = "  wire [" + (16 * items.length - 1) + ":0] " + nm + " = {";
        if ((head + items.join(", ") + "};").length <= 80) { rows.push(head + items.join(", ") + "};"); return; }
        rows.push(head);
        items.forEach(function (t, i) { rows.push("    " + t + (i < items.length - 1 ? "," : "")); });
        rows.push("  };");
      };
      rows = rows.concat(Wizard.comment("  ", ["in_a and in_b are the parts, 16 bits per block, and o their products."]));
      bus("in_a", "x"); bus("in_b", "y");
      rows.push("  wire [" + (32 * prods.length - 1) + ":0] o;");
      prods.forEach(function (q, i) { rows.push("  assign " + q.n + " = o[" + (32 * i + q.pw - 1) + ":" + 32 * i + "];"); });
    }
    var opt = { x: one ? cat("x")[0] : "in_a", y: one ? cat("y")[0] : "in_b", out: "o", fast: d.fast,
      xSigned: signOf(xs), ySigned: signOf(ys) };
    if (d.direct) {
      // The block's output register is p: it takes a product only when one is
      // there, and 0 at a reset.
      rows = rows.concat(Wizard.comment("  ", [
        "The block's last register is p.",
        "It takes 0 while reset is 1, and keeps its value when no new product comes."
      ]));
      opt.clear = "reset";
      opt.hold = "!(" + onAt(N - 1) + " || reset)";
    }
    products = products.concat(Wizard.comment("  ", [
      "A build defines SYNTHESIZE and uses the DSP block" + (one ? "." : "s."),
      "A simulation takes the plain code after `else."
    ]), ["`ifdef SYNTHESIZE"], rows, mac16(d, prods.length, opt), ["`else"]);
    products = products.concat(plainCode);
    if (d.direct) products = products.concat(finish(["rp"], fin, "rp <= " + zeroOf(PW) + ";"), ["  assign p = rp;"]);
    products.push("`endif");
  } else {
    products = products.concat(plainCode);
  }
  // The registers p and its signals come from, with their reset.
  function finish(regs, lines, zero) {
    var when = onAt(N - 1);
    return ["  always @(posedge clk) begin", "    if (reset) " + zero, "    else if (" + when + ") " +
      (lines.length > 1 ? "begin" : lines[0])].concat(lines.length > 1 ? lines.map(function (l) { return "      " + l; }).concat(["    end"]) : [], ["  end"]);
  }
  L = L.concat(products);
  if (S.length) {
    L = L.concat(Wizard.comment("  ", ["Each step's registers, whose values count only when their bit of on is 1."]));
    L = L.concat(clocked(S));
  }
  if (d.handshake) ctl.push("p_valid <= " + onAt(N - 1) + ";");
  if (!ownP) {
    if (fin.length > 1) ctl = ctl.concat(["if (" + onAt(N - 1) + ") begin"], fin.map(function (l) { return "  " + l; }), ["end"]);
    else ctl.push("if (" + onAt(N - 1) + ") " + fin[0]);
  }
  L = L.concat(Wizard.comment("  ", ["What reset clears: on" + (ownP ? "" : ", p") + (d.handshake ? ", p_valid" : "") + (d.split && d.acc ? ", total_lo" : "") + "."]));
  L.push("  always @(posedge clk) begin", "    if (reset) begin", "      on <= " + zeroOf(N - 1) + ";");
  if (!ownP) L.push("      p <= " + zeroOf(PW) + ";");
  if (d.handshake) L.push("      p_valid <= 1'b0;");
  if (d.split && d.acc) L.push("      total_lo <= " + zeroOf(d.lowBits + 1) + ";");
  L.push("    end else begin");
  ctl.forEach(function (l) { L.push("      " + l); });
  L.push("    end", "  end");
  return L;
}

// The module that reuses one DSP block: it multiplies the numbers' parts one
// after the other, and adds each product to the sum.
function reusedBody(d) {
  var L = [], k = d.k, n = d.parts, four = n === 4, PW = d.PW, last = n - 1;
  var add = function (parts) { L = L.concat(Wizard.comment("  ", parts)); };
  var ew = 2 * k;
  var pw = four ? 2 : 1, P = function (v) { return pw + "'d" + v; };
  add(["part is the step of the multiply under way, 0 to " + last + ", while busy is 1.",
    "New numbers are taken when nothing is under way, or in its last step."]);
  L.push(regDecl(1, "busy"), regDecl(pw, "part"));
  L.push(wireDecl(1, "free", "!busy || part == " + P(last)));
  L.push("  assign ready = free;");
  add(["The numbers taken" + (d.hasC && d.c.port ? ", c included." : ".")]);
  if (d.a.port) L.push(regDecl(d.a.w, "ra"));
  if (d.b.port) L.push(regDecl(d.b.w, "rb"));
  var S = [], T = [];
  if (d.a.port) T.push("ra <= a;");
  if (d.b.port) T.push("rb <= b;");
  if (d.hasC && d.c.port) { L.push(regDecl(d.c.w, "rc")); T.push("rc <= c;"); }
  if (d.acc) { L.push(regDecl(1, "rclear")); T.push("rclear <= clear;"); }
  // Each number as two parts of k bits.
  var bits = function (net, w, parts, s) { return parts > 1 ? widen(net, w, ew, s) : widen(net, w, k, s); };
  add(["x and y are the parts to multiply now, " + k + " bits each: the low part, then the high one."]);
  var sel = function (nm, net, w, parts, s, bit) {
    if (parts === 1) { L.push(wireDecl(k, nm, bits(net, w, 1, s))); return; }
    L.push(wireDecl(ew, net + "_x", bits(net, w, 2, s)));
    L.push(wireDecl(k, nm, bit + " ? " + bitsAt(net + "_x", ew - 1, k) + " : " + bitsAt(net + "_x", k - 1, 0)));
  };
  sel("x", d.a.port ? "ra" : "a", d.a.w, d.partsA, d.a.s, four ? "part[0]" : "part");
  sel("y", d.b.port ? "rb" : "b", d.b.w, d.partsB, d.b.s, four ? "part[1]" : "part");
  // Signed when it's the high part of a signed number.
  var hiA = !d.a.s ? "1'b0" : d.partsA === 1 ? "x[" + (k - 1) + "]" : (four ? "part[0]" : "part") + " && x[" + (k - 1) + "]";
  var hiB = !d.b.s ? "1'b0" : d.partsB === 1 ? "y[" + (k - 1) + "]" : (four ? "part[1]" : "part") + " && y[" + (k - 1) + "]";
  if (d.any) {
    add(["1 when a part has the sign of a number below 0."]);
    L.push(wireDecl(1, "x_minus", hiA), wireDecl(1, "y_minus", hiB));
  }
  // ----- The product of the parts -----
  var fw = 2 * k + 1, f = "m";
  if (d.mac) {
    L.push("  wire [31:0] m;");
    add(["A build defines SYNTHESIZE and uses the DSP block.", "A simulation takes the plain code after `else."]);
    L.push("`ifdef SYNTHESIZE");
    L = L.concat(mac16(d, 1, { x: "x", y: "y", out: "m" }));
    L.push("`else");
    L.push(regDecl(16, "rx"), regDecl(16, "ry"), regDecl(32, "rm"));
    L = L.concat(clocked(["rx <= x;", "ry <= y;", "rm <= rx * ry;"]));
    L.push("  assign m = rm;", "`endif");
    if (d.any) {
      add(["The block multiplies the parts as unsigned.",
        "A part with a minus sign counts 65536 too much, so the other part is taken off",
        "the product's high half."]);
      L.push(regDecl(16, "fix_1"), regDecl(16, "fix_2"), regDecl(1, "minus_1"), regDecl(1, "minus_2"), regDecl(33, "f"));
      L.push(wireDecl(16, "m_hi", "m[31:16] - fix_2"));
      S.push("fix_1 <= (x_minus ? y : 16'd0) + (y_minus ? x : 16'd0);", "fix_2 <= fix_1;");
      // The product is below 0 when just one part is, unless the other is 0.
      S.push("minus_1 <= x_minus != y_minus;", "minus_2 <= minus_1;");
      S.push("f <= {minus_2 && m_hi[15], m_hi, m[15:0]};");
      f = "f";
    }
  } else {
    var s = d.any;
    fw = s ? 2 * k + 2 : 2 * k;
    var kw = s ? k + 1 : k;
    if (s) L = L.concat(Wizard.comment("  ", ["A part has one bit more, its sign, for a signed multiply."]));
    L.push(regDecl(kw, "rx", s), regDecl(kw, "ry", s), regDecl(fw, "m", s));
    S.push("rx <= " + (s ? "{x_minus, x}" : "x") + ";", "ry <= " + (s ? "{y_minus, y}" : "y") + ";", d.guard ? "" : "m <= rx * ry;");
    S = S.filter(Boolean);
    if (d.guard) L = L.concat(bitRegisters([{ n: "m", w: fw, text: "rx * ry" }], s));
  }
  if (d.mac && !d.any) fw = 32;
  // ----- The sum -----
  var D = d.fix ? 4 : 3;
  add(["on_" + D + " is 1 when placed has a product, and part_" + D + " is its step."]);
  for (var i = 1; i <= D; i++) L.push(regDecl(1, "on_" + i));
  for (i = 1; i <= D; i++) { L.push(regDecl(pw, "part_" + i)); S.push("part_" + i + " <= part" + (i > 1 ? "_" + (i - 1) : "") + ";"); }
  add([four ? "Each product at its place: part 0 at bit 0, 1 and 2 at bit " + k + ", 3 at bit " + 2 * k + "." :
    "Each product at its place: part 0 at bit 0, and 1 at bit " + k + "."]);
  var sh = function (by) { return "{" + widen(f, fw, PW - by, d.any) + ", " + Wizard.dec(0, by) + "}"; };
  var at = "part_" + (D - 1);
  var pick = [at + " == " + P(0) + " ? " + widen(f, fw, PW, d.any) + " :"];
  if (four) pick.push("    " + at + " == " + P(3) + " ? " + sh(2 * k) + " :");
  pick.push("    " + sh(k) + ";");
  L.push(regDecl(PW, "placed"));
  S.push.apply(S, ["placed <= " + pick[0]].concat(pick.slice(1)));
  var init = Wizard.dec(0, PW);
  // A value that belongs to a multiply, held until its first product is added:
  // the iCE40's extra step for signed numbers needs one more register.
  var held = function (net, w, value) {
    var first = d.fix ? net + "_1" : net;
    L.push(regDecl(w, first));
    S.push("if (part == " + P(1) + ") " + first + " <= " + value + ";");
    if (d.fix) { L.push(regDecl(w, net)); S.push(net + " <= " + first + ";"); }
  };
  if (d.hasC) {
    var c = addend(d, d.c.port ? "rc" : "c", PW);
    if (d.c.port) {
      add(["The sum starts from " + (c.sign === "+" ? "c" : "-c") + "."]);
      held("start", PW, c.sign === "+" ? c.text : Wizard.dec(0, PW) + " - " + c.text);
      init = "start";
    } else init = c.sign === "+" ? c.text : "-" + c.text;
  }
  if (d.acc) {
    add(["The sum starts from the total so far, or from 0 after clear."]);
    held("fresh", 1, "rclear");
    init = "fresh ? " + Wizard.dec(0, PW) + " : p";
  }
  add(["sum is what's added up so far, and next has this product too."]);
  L.push(regDecl(PW, "sum"));
  var end = "on_" + D + " && part_" + D + " == " + P(last);
  if (!d.hasC && !d.acc) {
    // Faster than choosing 0 before the sum.
    L.push(wireDecl(1, "done", end), wireDecl(PW, "next", "sum + placed"));
    S.push("sum <= done || !on_" + D + " ? " + Wizard.dec(0, PW) + " : next;");
    end = "done";
  } else {
    L.push(wireDecl(PW, "from", "part_" + D + " == " + P(0) + " ? " + (/\?/.test(init) ? "(" + init + ")" : init) + " : sum"));
    L.push(wireDecl(PW, "next", "from + placed"));
    S.push("if (on_" + D + ") sum <= next;");
  }
  S.push("if (valid && free) begin");
  T.forEach(function (t) { S.push("  " + t); });
  S.push("end");
  add(["Each step's registers."]);
  L = L.concat(clocked(S));
  add(["What reset clears."]);
  L.push("  always @(posedge clk) begin", "    if (reset) begin", "      busy <= 1'b0;", "      part <= " + P(0) + ";");
  for (i = 1; i <= D; i++) L.push("      on_" + i + " <= 1'b0;");
  L.push("      p <= " + Wizard.dec(0, PW) + ";");
  if (d.handshake) L.push("      p_valid <= 1'b0;");
  L.push("    end else begin");
  L.push("      if (free) busy <= valid;");
  L.push("      part <= " + (four ? "busy ? part + 2'd1 : 2'd0" : "busy && !part") + ";");
  L.push("      on_1 <= busy;");
  for (i = 2; i <= D; i++) L.push("      on_" + i + " <= on_" + (i - 1) + ";");
  if (d.handshake) L.push("      p_valid <= " + end + ";");
  L.push("      if (" + end + ") p <= next;");
  L.push("    end", "  end");
  return L;
}

var wizard = new DspWizard();
