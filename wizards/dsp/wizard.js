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

function hasMac16(context) {
  return context.fpga.family === "ice40" && MAC16_DEVICES.indexOf(context.fpga.nextpnr_device) >= 0;
}

class DspWizard extends Wizard {
  // Version 3 had one Numbers field for both numbers, and only A * B.
  upgrade(p, version, context) {
    if (version < 4) {
      p.operation = "multiply";
      p.a_mode = "port";
      p.a_signed = p.b_signed = p.numbers === "signed" ? "yes" : "no";
      p.optimize = "balanced";
      p.enable = p.valid = p.ready = "no";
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
    // WIDTH_A and WIDTH_B, as parameters, set the sizes where the module is
    // instantiated; a required one shows 16 there.
    var aMode = params.width_a_mode || "hard_coded", bMode = params.width_b_mode || "hard_coded";
    var aParam = aMode !== "hard_coded", bParam = bMode !== "hard_coded", byParam = aParam || bParam;
    var exA = aMode === "required" ? 16 : params.width_a;
    var exB = bMode === "required" ? 16 : params.width_b;
    var exP = exA + exB;
    // Each width, a number or the parameter's name.
    var wa = aParam ? "WIDTH_A" : exA, wb = bParam ? "WIDTH_B" : exB;
    var wp = byParam ? wa + "+" + wb : exP;
    var signed = d.sa;
    var mac = d.mac;
    var most = mac ? 16 : 18;
    var cell = d.cell;
    var s = signed ? " signed" : "";
    var points = [];
    [["WIDTH_A", "A's bits", aMode, exA], ["WIDTH_B", "B's bits", bMode, exB]].forEach(function (x) {
      if (x[2] === "optional") points.push(x[0] + ", " + x[1] + ", is " + x[3] + " unless the instantiation sets it.");
      if (x[2] === "required") points.push(x[0] + ", " + x[1] + ", has no default: the instantiation sets it.");
      if (x[2] !== "hard_coded") points.push(x[0] + " must be 2 to " + most + ".");
    });
    var L = Wizard.describe("Multiplier: P = A * B, " + (signed ? "signed" : "unsigned") + ", " + wa + " by " + wb +
      " bits.", points.concat([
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
    ])));
    if (byParam) {
      L.push("module " + name + " #(");
      var hp = [];
      [["WIDTH_A", aMode, exA], ["WIDTH_B", bMode, exB]].forEach(function (x) {
        if (x[1] === "optional") hp.push("parameter integer " + x[0] + " = " + x[2]);
        if (x[1] === "required") hp.push("parameter integer " + x[0]);
      });
      hp.forEach(function (h, i) {
        var r = h.indexOf("=") < 0;
        L.push("    " + h + (i < hp.length - 1 ? "," : "") + "  // " + (r ? "required, " : "") + "2 to " + most);
      });
      L.push(") (");
    } else {
      L.push("module " + name + " (");
    }
    var p = [
      ["input", "wire", 1, "clk", "Works at its rising edge"],
      ["input", "wire", 1, "reset", "1: stop, p back to 0"],
      ["input", "wire" + s, wa, "a", "The first number"],
      ["input", "wire" + s, wb, "b", "The second number"],
      ["output", "wire" + s, wp, "p", byParam ? "a * b, 2 cycles later" : "a * b, 2 cycles after them"]
    ];
    L = L.concat(Wizard.ports(p));
    L.push(");");
    [["WIDTH_A", aParam], ["WIDTH_B", bParam]].forEach(function (x) {
      if (!x[1]) return;
      L.push("  // A " + x[0] + " outside 2 to " + most + " stops the build.");
      L.push("  if (" + x[0] + " < 2 || " + x[0] + " > " + most + ") begin : g_" + x[0].toLowerCase() + "_check");
      L.push("    $error(\"" + x[0] + " must be 2 to " + most + ".\");");
      L.push("  end");
    });
    var plain = function () {
      var G = [];
      // Verible pads the ranges of a run of regs to the widest.
      var msb = function (w) { return typeof w === "string" ? w + "-1" : String(w - 1); };
      var hw = Math.max(msb(wa).length, msb(wb).length, msb(wp).length);
      var rg = function (w) {
        var hi = msb(w);
        while (hi.length < hw) hi = " " + hi;
        return "[" + hi + ":0] ";
      };
      // '0 is 0 at any width, for one set by a parameter.
      var zero = function (w) { return byParam ? "'0" : w + (signed ? "'sd0" : "'d0"); };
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
      // The inputs narrower than the block's 16 bits, or that may be.
      var widened = [["a", wa], ["b", wb]].filter(function (x) {
        return typeof x[1] === "string" || x[1] < 16;
      }).map(function (x) { return x[0]; });
      var ext = function (n, w) {
        // 16'(x) widens x to 16 bits: with its sign bit if signed, with 0s if not.
        if (typeof w === "string") return "16'(" + n + ")";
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
      if (byParam) L.push("  assign p = o[" + wp + "-1:0];");
      else if (wp < 32) L.push("  assign p = o[" + (wp - 1) + ":0];");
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
        "That one's 32 bits are o" + (byParam ? ", and p is its low " + wa + " + " + wb + " bits." :
          wp < 32 ? ", and p is its low " + wp + " bits." : ", and p."),
        "While clear is 1, it takes 0 at each rising edge of clk.",
        "So p is 0 for the cycle after reset too, as in the plain code.",
        "The a and b registers needn't be cleared then."
      ].concat(byParam ? [
        widened.join(" and ") + (widened.length > 1 ? " are" : " is") + " widened to the block's 16 bits.",
        "16'(x) widens x: with copies of its sign bit if signed, with 0s if not."
      ] : wa < 16 || wb < 16 ? [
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
      text: Wizard.verible(L), file: name + (byParam ? ".sv" : ".v"),
      // The instantiation's wires have the example's widths.
      instantiation: Wizard.wiring(name, p.map(function (q) {
        var w = { WIDTH_A: exA, WIDTH_B: exB }[q[2]];
        if (q[3] === "p") w = exP;
        return typeof q[2] === "string" ? [q[0], q[1], w, q[3], q[4]] : q;
      }), null, null, [["WIDTH_A", exA, aMode], ["WIDTH_B", exB, bMode]].filter(function (x) {
        return x[2] === "required";
      }).map(function (x) { return [x[0], x[1]]; })),
      // The name suggested says its sizes: multiplier_16x16_signed. With a
      // parameter, it says none.
      module_name: "multiplier" + (byParam ? "" : "_" + wa + "x" + wb) + (signed ? "_signed" : ""),
      results: d.results
    };
    if (d.warnings.length) out.warnings = d.warnings;
    return out;
  }
}

// The DSP blocks of the iCE40s that have them, by nextpnr's device.
var MAC16_COUNT = { up5k: 8, up3k: 4, u4k: 4, u2k: 4, u1k: 2 };

// ---------- Numbers and nets ----------

// a + b, where either may be a parameter's text, such as WIDTH_A.
function plus(a, b) {
  if (isNum(a) && isNum(b)) return a + b;
  return b === 0 ? a : a === 0 ? b : a + "+" + b;
}

// The fewest bits that hold a whole number, with a sign bit when it's below 0.
function bitsOf(v) {
  var bits = 1;
  if (v < 0) while (-Math.pow(2, bits - 1) > v) bits++;
  else while (Math.pow(2, bits) <= v) bits++;
  return bits;
}

// A whole number as a sized constant: 8'd10 or -8'sd10.
function constant(v, bits) {
  return v < 0 ? "-" + bits + "'sd" + (-v) : bits + "'d" + v;
}

// Bits hi to lo of a net.
function bitsAt(net, hi, lo) { return net + "[" + hi + (hi === lo ? "" : ":" + lo) + "]"; }

// `net`, of `from` bits, made `to` bits wide: with copies of its sign bit
// when it's signed, else with 0s; or its low bits when `to` is fewer.
function widen(net, from, to, signed) {
  if (from === to) return net;
  if (!isNum(from) || !isNum(to)) return (isNum(to) ? to : "(" + to + ")") + "'(" + net + ")";
  if (from > to) return bitsAt(net, to - 1, 0);
  var n = to - from;
  if (!signed) return "{" + Wizard.dec(0, n) + ", " + net + "}";
  // The sign bit of bits hi to lo of a net is bit hi of the net.
  var part = /^(\w+)\[(\d+)(:\d+)?\]$/.exec(net);
  var sign = part ? part[1] + "[" + part[2] + "]" : from > 1 ? net + "[" + (from - 1) + "]" : net;
  return "{{" + n + "{" + sign + "}}, " + net + "}";
}

// ---------- What the values ask for ----------

// The module's design from the form's values: its sizes, how many DSP blocks
// it takes, its delay, its results and warnings; or { error }.
function multiplierDesign(params, context) {
  var bad = Wizard.badName("module name", params.module_name);
  if (bad) return { error: bad };
  var family = context.fpga.family, part = context.fpga.part_number;
  var mac = hasMac16(context);
  var d = { mac: mac, cell: mac ? "SB_MAC16" : DSP_CELLS[family], warnings: [] };
  // The widest numbers one block multiplies.
  var most = mac ? 16 : 18;
  d.op = params.operation;
  d.hasC = d.op === "multiply_add" || d.op === "multiply_subtract";
  d.acc = d.op === "accumulate";
  d.aMode = params.a_mode;
  d.cMode = d.hasC ? params.c_mode : null;
  d.aWidthMode = d.aMode === "hard_coded" ? "hard_coded" : params.width_a_mode || "hard_coded";
  d.bWidthMode = params.width_b_mode || "hard_coded";
  d.exB = d.bWidthMode === "required" ? 16 : params.width_b;
  d.a = params.a;
  d.c = params.c;
  if (d.aMode === "hard_coded" || d.aMode === "optional") {
    if (d.a !== Math.floor(d.a)) return { error: "A must be a whole number." };
    if (d.a === 0) return { error: "A is 0, so A times B is always 0. Choose another number." };
  }
  if (d.aMode === "hard_coded") {
    // A fixed number has the bits it needs, and its sign.
    d.exA = Math.max(bitsOf(d.a), 2);
    d.sa = d.a < 0;
  } else {
    d.exA = d.aWidthMode === "required" ? 16 : params.width_a;
    d.sa = params.a_signed === "yes";
  }
  d.sb = params.b_signed === "yes";
  d.any = d.sa || d.sb;
  var sizes = [["A", d.exA, d.aWidthMode], ["B", d.exB, d.bWidthMode]];
  for (var i = 0; i < 2; i++) {
    var w = sizes[i][1];
    if (!(w >= 2 && w <= 32 && w === Math.floor(w))) return { error: "Width " + sizes[i][0] + " must be 2 to 32 bits." };
  }
  d.byWidth = d.aWidthMode !== "hard_coded" || d.bWidthMode !== "hard_coded";
  if (d.aWidthMode !== "hard_coded" && d.aMode !== "port") {
    return { error: "When A is a parameter, its width can't be one too. Make Width A hard-coded." };
  }
  // An unsigned number needs one bit more next to a signed one, which the
  // iCE40's blocks have and the others take from their 18.
  var fits = function (w, s) { return w <= (!mac && d.any && !s ? 17 : most); };
  var one = fits(d.exA, d.sa) && fits(d.exB, d.sb);
  if (d.byWidth && !one) {
    // The most bits of each number, one fewer for an unsigned one next to a
    // signed one.
    var limit = function (s) { return !mac && d.any && !s ? 17 : most; };
    var la = limit(d.sa), lb = limit(d.sb), here = " on this board";
    var fixedA = d.aMode === "hard_coded";
    var byA = d.aWidthMode !== "hard_coded", byB = d.bWidthMode !== "hard_coded";
    return { error: (byA && byB ? "Width A and Width B are parameters" : (byA ? "Width A" : "Width B") + " is a parameter") + ", so " +
      (fixedA ? "it can be at most " + lb + " bits" + here + ", and A must fit in " + la + " bits" :
        la === lb ? "both widths can be at most " + la + " bits" + here :
          "Width A can be at most " + la + " bits, and Width B " + lb + "," + here) +
      ". For wider numbers, make " + (fixedA ? "Width B" : "both widths") + " hard-coded." };
  }
  if (d.aMode === "optional") {
    var lo = d.sa ? -Math.pow(2, d.exA - 1) : 0, hi = Math.pow(2, d.sa ? d.exA - 1 : d.exA) - 1;
    if (d.a < lo || d.a > hi) return { error: "A, " + d.a + ", doesn't fit in " + d.exA + (d.sa ? " signed" : " unsigned") +
      " bits: they hold " + lo + " to " + hi + "." };
    if (d.a > 2147483647) return { error: "A as a parameter can be up to 2147483647. Choose a smaller number, or make it hard-coded." };
  }
  // The product's bits, and p's.
  d.W = d.exA + d.exB;
  if (d.cMode === "hard_coded" || d.cMode === "optional") {
    if (d.c !== Math.floor(d.c)) return { error: "C must be a whole number." };
    if (!d.any && d.c < 0) {
      return { error: "C is below 0, and A and B are unsigned. Use " + (d.op === "multiply_add" ? "A × B − C" : "A × B + C") +
        " with a C above 0." };
    }
    var most_c = Math.pow(2, d.any ? d.W - 1 : d.W) - 1;
    if (Math.abs(d.c) > most_c) return { error: "C, " + d.c + ", doesn't fit in the " + d.W + " bits of A × B." };
    if (d.cMode === "optional" && Math.abs(d.c) > 2147483647) {
      return { error: "C as a parameter can be up to 2147483647. Choose a smaller number, or make it hard-coded." };
    }
  }
  if (d.acc) {
    var t = params.accumulator_bits;
    if (!(t === Math.floor(t) && t >= d.W && t <= 80)) {
      return { error: "The accumulator must have " + d.W + " to 80 bits: A × B has " + d.W + "." };
    }
    d.PW = t;
  } else {
    d.PW = d.W + (d.hasC ? 1 : 0);
  }
  // Unsigned A x B - C can go below 0, so its result is signed.
  d.signedP = d.any || d.op === "multiply_subtract";
  // yosys before YosysHQ/yosys#6685 loses the high bits of a signed product
  // when it moves its register into a Xilinx DSP block, if the product needs
  // fewer bits than its register has, as with a constant.
  d.guard = d.cell === "DSP48E1" && d.any;
  // A fixed power of 2 is only a shift.
  d.shift = d.aMode === "hard_coded" && !d.byWidth && d.a > 0 && Math.log2(d.a) % 1 === 0 ? Math.log2(d.a) : null;
  // The bits a multiply is split at, when one block isn't enough.
  d.k = mac ? 16 : 17;
  d.partsA = one || d.exA <= d.k ? 1 : 2;
  d.partsB = one || d.exB <= d.k ? 1 : 2;
  d.parts = d.shift !== null ? 1 : d.partsA * d.partsB;
  d.reuse = params.optimize === "blocks" && d.parts > 1;
  d.level = { delay: 0, balanced: 1, speed: 2 }[params.optimize === "blocks" ? "balanced" : params.optimize];
  d.enable = params.enable === "yes";
  d.valid = d.enable && params.valid === "yes";
  d.hold = d.valid && params.ready === "yes";
  if (d.reuse && !d.enable) {
    return { error: "With Fewest DSP blocks, one block does this multiply in " + d.parts +
      " steps, so the module must know when to start. Set Enable input to Yes." };
  }
  d.guard = d.guard && d.shift === null && (d.aMode !== "port" || d.parts > 1);
  d.classic = d.op === "multiply" && d.aMode === "port" && !d.enable && d.parts === 1 && d.level < 2 && d.sa === d.sb;
  timing(d);
  d.blocks = !d.cell || d.shift !== null ? 0 : d.reuse ? 1 : d.parts;
  var have = mac ? MAC16_COUNT[context.fpga.nextpnr_device] : null;
  if (!d.cell && d.shift === null) {
    d.warnings.push(family === "gw5a" ?
      "The open source tools don't put a multiply in the GW5A's DSP blocks yet: it's built " +
        "in logic, which takes many LUTs." :
      "The " + part + " has no DSP blocks: the multiply is built in " +
        "logic, which takes many LUTs.");
  }
  if (have && d.blocks > have) d.warnings.push("It needs " + d.blocks + " DSP blocks, and the " + part + " has " + have + ".");
  d.results = [];
  // A width without a default has no value here (the instantiation's is only
  // an example), so the product's bits are left out.
  if (d.aWidthMode !== "required" && d.bWidthMode !== "required") {
    d.results.push({ id: "product_bits", label: (d.op === "multiply" ? "Product" : "Result") + (d.byWidth ? ", as instantiated" : ""),
      value: d.PW, unit: d.signedP ? "bits, signed" : "bits, unsigned" });
  }
  d.results.push({ id: "latency", label: "Delay", value: d.latency, unit: "clock cycles" });
  d.results.push({ id: "interval", label: "New multiply every", value: d.reuse ? d.parts : 1, unit: d.reuse ? "clock cycles" : "clock cycle" });
  if (d.cell) d.results.push({ id: "blocks", label: "DSP blocks", value: d.blocks, unit: have ? "of " + have : undefined });
  d.results.push({ id: "cell", label: "Built in", value: d.shift !== null || !d.cell ? "logic" : d.cell, emphasize: !d.cell && d.shift === null });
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
  d.fast = d.level === 2 && d.shift === null;
  d.product = d.fast ? 3 : 2;
  d.wide = d.parts > 1;
  // A step of its own before the sum: the middle parts together, and C.
  d.mid = d.wide && d.level > 0 && (d.parts === 4 || d.hasC);
  var longest = Math.max(d.wide ? d.PW - d.k : 0, d.acc ? d.PW : 0, d.mid && d.hasC ? d.PW : 0);
  // The fastest clock adds more than 32 bits in two steps, low half first.
  d.split = d.level === 2 && !d.byWidth && longest > 32;
  // The product straight in p, with no sum after it.
  d.direct = !d.wide && d.op === "multiply" && !d.guard;
  var n = d.product + (d.mid ? 1 : 0);
  if (d.level === 0 && !d.direct) n += 1;
  else n += (d.wide ? 1 : 0) + (d.acc ? 1 : 0) + (!d.wide && (d.hasC || (d.guard && !d.acc)) ? 1 : 0);
  d.latency = n + (d.split ? 1 : 0);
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
    ["CLK", "clk"], ["CE", o.ce || "1'b1"], ["A", at(o.x, 16)], ["B", at(o.y, 16)], ["C", "16'd0"],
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
function clocked(lines, when) {
  if (!lines.length) return [];
  if (when) lines = ["if (" + when + ") begin"].concat(lines.map(function (l) { return "  " + l; }), ["end"]);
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
  var most = d.mac ? 16 : 18;
  d.wa = d.aWidthMode === "hard_coded" ? d.exA : "WIDTH_A";
  d.wb = d.bWidthMode === "hard_coded" ? d.exB : "WIDTH_B";
  d.w = plus(d.wa, d.wb);
  d.pw = d.acc ? d.PW : plus(d.w, d.hasC ? 1 : 0);
  var aParam = d.aMode === "optional" || d.aMode === "required";
  var cParam = d.cMode === "optional" || d.cMode === "required";
  var byParam = d.byWidth || aParam || cParam;
  // The instantiation's example for a required A or C: small, so it fits.
  var exampleA = d.exA === 2 && d.sa ? 1 : 3, exampleC = 3;
  var list = [
    param(d.aWidthMode, "WIDTH_A", d.exA, d.exA, "A's bits", "2 to " + most),
    param(d.bWidthMode, "WIDTH_B", d.exB, d.exB, "B's bits", "2 to " + most),
    param(aParam ? d.aMode : "hard_coded", "A", d.a, exampleA, "which multiplies B", "a number of " + d.exA + " bits"),
    param(cParam ? d.cMode : "hard_coded", "C", d.c, exampleC, "the number " + (d.op === "multiply_add" ? "added" : "subtracted"),
      d.any ? "a whole number" : "0 or more")
  ];
  var formula = { multiply: "a * b", multiply_add: "a * b + c", multiply_subtract: "a * b - c", accumulate: "a * b" }[d.op];
  if (d.aMode === "hard_coded") formula = formula.replace("a", String(d.a));
  if (aParam) formula = formula.replace("a", "A");
  if (d.cMode === "hard_coded") formula = d.c < 0 ? formula.replace("+ c", "- " + -d.c).replace("- c", "+ " + -d.c) : formula.replace(/c$/, String(d.c));
  if (cParam) formula = formula.replace(/c$/, "C");
  var numbers = d.aMode === "port" && !d.byWidth ? d.wa + " by " + d.wb + " bits" : null;
  var first = d.acc ? "Multiply-accumulator: p is the running total of " + formula + "." : "Multiplier: p = " + formula + (numbers ? ", " + numbers : "") + ".";

  // ----- Its description -----
  var pts = [];
  var who = d.aMode === "port" ? "a and b are" : "b is";
  if (d.aMode === "port" && d.sa !== d.sb) pts.push("a is " + (d.sa ? "signed" : "unsigned") + ", and b is " + (d.sb ? "signed" : "unsigned") + ".");
  else pts.push(who + " " + (d.sb ? "signed" : "unsigned") + ".");
  if (d.signedP && !d.sa && !d.sb) pts.push("p is signed: it's below 0 when c is more than the product.".replace("c is", d.cMode === "port" ? "c is" : "C is"));
  pts.push("p comes " + d.latency + " clock cycles after " + (d.aMode === "port" ? "its a and b" : "its b") + ".");
  var pair = d.aMode === "port" ? "a and b" : "b", take = d.aMode === "port" ? "are" : "is";
  if (d.reuse) pts.push("One DSP block does it in " + d.parts + " steps, so a multiply can start every " + d.parts + " cycles.");
  else if (d.enable) pts.push("A new multiply can start every cycle.");
  else pts.push("A new multiply starts every cycle.");
  if (d.enable) {
    if (d.reuse || d.hold) {
      pts.push(pair + " " + take + " taken at each clock edge where enable and ready are both 1.");
      pts.push("While ready is 0, keep enable and " + pair + " as they are.");
    } else pts.push(pair + " " + take + " taken at each clock edge where enable is 1.");
  }
  if (d.valid && !d.hold) pts.push("p_valid is 1 for a cycle with each result, and p keeps it until the next.");
  else if (d.hold) pts.push("A result is taken at each clock edge where p_valid and p_ready are both 1.", "Until then, p and p_valid stay as they are.");
  else if (d.enable) pts.push("p keeps each result until the next one.");
  if (d.acc) {
    pts.push("clear, 1 with " + pair + ", starts a new total: p is then this product alone.");
    pts.push("A total too large for p's " + d.PW + " bits goes around, as a counter does.");
  }
  pts.push("reset drops the multiplies under way, and p is 0 until the next result.");
  if (d.shift !== null) pts.push("Multiplying by " + d.a + " is only a shift, so it needs no DSP block.");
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
  if (d.enable) ports.push(["input", "wire", 1, "enable", "1: " + pair + " " + (d.aMode === "port" ? "are here" : "is here")]);
  if (d.acc) ports.push(["input", "wire", 1, "clear", "1: start a new total"]);
  if (d.aMode === "port") ports.push(["input", sg(d.sa), d.wa, "a", "The first number"]);
  ports.push(["input", sg(d.sb), d.wb, "b", d.aMode === "port" ? "The second number" : "The number"]);
  if (d.cMode === "port") ports.push(["input", sg(d.any), d.w, "c", d.op === "multiply_add" ? "The number to add" : "Number to subtract"]);
  if (d.hold) ports.push(["input", "wire", 1, "p_ready", "1: p can be taken"]);
  if (d.reuse || d.hold) ports.push(["output", "wire", 1, "ready", "1: can take " + pair]);
  // On iCE40 p may be the block's own register.
  var inBlock = d.direct && !d.reuse && d.mac && d.shift === null;
  ports.push(["output", inBlock ? sg(d.signedP) : "reg" + (d.signedP ? " signed" : ""), d.pw,
    inBlock || d.byWidth ? "p" : "p = " + (isNum(d.pw) ? Wizard.dec(0, d.pw) : "'0"), d.acc ? "The total" : "The result"]);
  if (d.valid) ports.push(["output", "reg", 1, d.byWidth ? "p_valid" : "p_valid = 1'b0", "1: p has a result"]);
  L = L.concat(Wizard.ports(ports));
  L.push(");");

  // With a width by parameter, their starting values would make long lines.
  if (d.byWidth && !inBlock) L.push("  initial p = '0;");
  if (d.byWidth && d.valid) L.push("  initial p_valid = 1'b0;");

  // ----- Checks of the parameters -----
  [["WIDTH_A", d.aWidthMode, d.sa], ["WIDTH_B", d.bWidthMode, d.sb]].forEach(function (x) {
    if (x[1] === "hard_coded") return;
    var hi = !d.mac && d.any && !x[2] ? 17 : most;
    L.push("  // A " + x[0] + " outside 2 to " + hi + " stops the build.");
    L = L.concat(buildCheck(x[0].toLowerCase(), x[0] + " < 2 || " + x[0] + " > " + hi, x[0] + " must be 2 to " + hi + "."));
  });
  if (aParam) {
    var al = d.sa ? -Math.pow(2, d.exA - 1) : 0, ah = Math.pow(2, d.sa ? d.exA - 1 : d.exA) - 1;
    var cond = [];
    if (!d.sa || d.exA < 32) cond.push("A < " + al);
    if (ah < 2147483647) cond.push("A > " + ah);
    if (cond.length) {
      L.push("  // An A that doesn't fit in its " + d.exA + " bits stops the build.");
      L = L.concat(buildCheck("a", cond.join(" || "), "A doesn't fit in " + d.exA + " bits."));
    }
  }
  if (cParam && !d.any) {
    L.push("  // A C below 0 stops the build.");
    L = L.concat(buildCheck("c", "C < 0", "C must be 0 or more."));
  }
  if (d.acc && d.byWidth) {
    L.push("  // An accumulator narrower than the product stops the build.");
    L = L.concat(buildCheck("accumulator", d.w + " > " + d.PW, "The product must have " + d.PW + " bits or less."));
  }
  if (d.aMode === "hard_coded" && d.shift === null) L.push("  wire " + (d.sa ? "signed " : "") + rangeOf(d.wa) + "a = " + constant(d.a, d.exA) + ";");
  if (aParam) L.push("  wire " + (d.sa ? "signed " : "") + rangeOf(d.wa) + "a = A[" + (d.exA - 1) + ":0];");

  L = L.concat(d.reuse ? reusedBody(d) : pipelineBody(d, inBlock));
  L.push("endmodule");

  // ----- Its use -----
  var shown = ports.map(function (q) {
    var w = q[2];
    if (typeof w === "string") w = { "WIDTH_A": d.exA, "WIDTH_B": d.exB }[w] || (q[3].indexOf("p") === 0 ? d.PW : d.W);
    return [q[0], q[1], w, q[3], q[4]];
  });
  var verb = { multiply: "multiplier", multiply_add: "multiply_add", multiply_subtract: "multiply_subtract", accumulate: "accumulator" }[d.op];
  var size = "";
  if (!d.byWidth && !aParam) {
    size = d.aMode === "hard_coded" ? "_" + (d.a < 0 ? "minus_" : "") + Math.abs(d.a) + "_by_" + d.exB + "bit" : "_" + d.exA + "x" + d.exB;
  }
  var out = {
    text: layout(L), file: name + (byParam ? ".sv" : ".v"),
    instantiation: Wizard.wiring(name, shown, null, null, paramOverrides(list)),
    module_name: verb + size + (d.any ? "_signed" : ""),
    results: d.results
  };
  if (d.warnings.length) out.warnings = d.warnings;
  return out;
}

// C as it's added: a net or a constant of `w` bits, and "+" or "-".
function addend(d, net, w) {
  var sign = d.op === "multiply_add" ? "+" : "-";
  if (d.cMode === "hard_coded") {
    if (d.c < 0) sign = sign === "+" ? "-" : "+";
    return { text: isNum(w) ? Wizard.dec(Math.abs(d.c), w) : "(" + w + ")'(" + Math.abs(d.c) + ")", sign: sign };
  }
  if (d.cMode !== "port") return { text: (isNum(w) ? w : "(" + w + ")") + "'(C)", sign: sign };
  return { text: widen(net, d.w, w, d.any), sign: sign };
}

// The registers after a Xilinx module's products (see d.guard), one per bit:
// yosys leaves these out of the DSP block. `list` has each one's name, width
// and product.
function bitRegisters(list, signed, step) {
  var L = Wizard.comment("  ", [
    "A register per bit keeps these out of the DSP block.",
    "Some versions of yosys lose a product's high bits when they move them there."
  ]);
  list.forEach(function (q) {
    L.push("  wire " + (signed ? "signed " : "") + rangeOf(q.w) + q.n + "_0 = " + q.text + ";");
  });
  L.push("  genvar n;");
  list.forEach(function (q) {
    L.push("  for (n = 0; n < " + q.w + "; n = n + 1) begin : g_" + q.n,
      "    always @(posedge clk) " + (step ? "if (" + step + ") " : "") + q.n + "[n] <= " + q.n + "_0[n];", "  end");
  });
  return L;
}

// The module whose multiply starts at any cycle: a pipeline of registers, each
// step's results in the next step's registers.
function pipelineBody(d, inBlock) {
  var L = [], pre = [], S = [], ctl = [], fin = [], k = d.k, any = d.any, PW = d.pw;
  var fixed = d.aMode !== "port";
  var N = d.latency, step = d.hold ? "step" : "";
  var note = function (list, ind) { S = S.concat(Wizard.comment(ind || "", list)); };
  if (d.hold) {
    L = L.concat(Wizard.comment("  ", ["step is 1 when the results can move on: no result waits to be taken."]));
    L.push(wireDecl(1, "step", "!p_valid || p_ready"));
    L.push("  assign ready = step;");
  }
  // on[i]: the numbers taken i + 1 cycles ago are here.
  L = L.concat(Wizard.comment("  ", [
    "on follows the numbers through the steps, a bit per step.",
    "A 1 in its last bit says that p's next value is ready."
  ]));
  L.push(regDecl(N - 1, "on"));
  var go = d.enable ? "enable" : "1'b1";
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
  var A = d.shift !== null ? [] : split("a", d.wa, d.partsA, d.sa), B = split("b", d.wb, d.partsB, d.sb);
  var prods = [];
  B.forEach(function (y, j) {
    A.forEach(function (x, i) {
      prods.push({ x: x, y: y, at: i + j, w: plus(x.w, y.w), s: x.s || y.s,
        n: d.wide ? (d.partsA > 1 ? (i ? "h" : "l") : "l") + (d.partsB > 1 ? (j ? "h" : "l") : "l") : "m" });
    });
  });
  // The registers of a number, or part of one, for a multiply in plain code: a
  // signed multiply takes an unsigned one with a 0 in front.
  var regW = function (f) { return plus(f.w, any && !f.s ? 1 : 0); };
  var plain = [], data = [], pdecl = [];
  (fixed ? [] : A).concat(B).forEach(function (f) {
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
  if (fixed) A.forEach(function (f) { pdecl.push("  wire " + (any ? "signed " : "") + rangeOf(regW(f)) + "r" + f.n + " = " + widen(f.src, f.w, regW(f), f.s) + ";"); });
  // A product in plain code has the bits its registers can give.
  prods.forEach(function (q) { q.pw = q.w; });
  if (d.shift !== null) prods = [{ n: "m", w: d.W, pw: d.W, s: d.sb, at: 0 }];
  var pre1 = d.fast ? "_1" : "";
  if (d.direct) {
    // p is the product's register.
    var from = d.shift !== null ? null : prods[0];
    if (d.shift !== null) {
      L.push(regDecl(d.wb, "rb", d.sb));
      S.push("rb <= b;");
      fin.push("p <= " + widen(d.shift ? "{rb, " + Wizard.dec(0, d.shift) + "}" : "rb", d.wb + d.shift, d.W, false) + ";");
      if (d.sb && d.wb + d.shift < d.W) {
        fin.pop();
        fin.push("p <= {{" + (d.W - d.wb - d.shift) + "{rb[" + (d.wb - 1) + "]}}, rb" + (d.shift ? ", " + Wizard.dec(0, d.shift) : "") + "};");
      }
    } else {
      if (d.fast) {
        pdecl.push(regDecl(from.pw, "m_1", any));
        store("m_1", from);
      }
      var val = d.fast ? "m_1" : times(from);
      if (inBlock) pdecl.push("  reg " + (any ? "signed " : "") + rangeOf(PW) + "rp = " + zeroOf(PW) + ";");
      fin.push((inBlock ? "rp" : "p") + " <= " + val + ";");
    }
  } else if (d.shift !== null) {
    L.push(regDecl(d.wb, "rb", d.sb));
    L.push(regDecl(d.W, "m"));
    S.push("rb <= b;");
    var sh = d.shift ? "{rb, " + Wizard.dec(0, d.shift) + "}" : "rb";
    S.push("m <= " + (d.wb + d.shift === d.W ? sh : d.sb ? "{{" + (d.W - d.wb - d.shift) + "{rb[" + (d.wb - 1) + "]}}, " + sh.replace(/^\{|\}$/g, "") + "}" : widen(sh, d.wb + d.shift, d.W, false)) + ";");
  } else {
    prods.forEach(function (q) {
      if (d.fast) {
        pdecl.push(regDecl(q.pw, q.n + "_1", any));
        store(q.n + "_1", q);
      }
      pdecl.push(regDecl(q.pw, "r" + q.n, any));
      if (d.fast) data.push("r" + q.n + " <= " + q.n + "_1;");
      else store("r" + q.n, q);
      L.push(wireDecl(q.pw, q.n, undefined, q.s && d.byWidth));
    });
  }

  // ----- The sums -----
  // Everything after the products is in unsigned arithmetic of p's width: two's
  // complement makes it right for signed numbers too, once they're widened.
  var hasC = d.hasC, cs = [], c = null;
  // c, delayed until the products are there.
  var delayC = function (cycles) {
    if (d.cMode !== "port") return "c";
    for (var i = 1; i <= cycles; i++) {
      L.push(regDecl(d.w, "c_" + i, d.any && d.byWidth));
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
  if (d.shift === null) {
    var plainCode = pdecl.concat(clocked(data, step), d.guard ? bitRegisters(bitRegs, any, step) : []);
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
        if (d.direct) rows.push("  assign p = " + (d.pw === 32 ? "o" : "o[" + (isNum(PW) ? PW - 1 : PW + "-1") + ":0]") + ";");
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
      if (step) opt.ce = "step";
      if (d.direct) {
        // The block's output register is p: it takes a product only when one is
        // there, and 0 at a reset.
        rows = rows.concat(Wizard.comment("  ", [
          "The block's last register is p.",
          "It takes 0 while reset is 1, and keeps its value when no new product comes."
        ]));
        if (step) opt.ce = "step || reset";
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
  }
  // The registers p and its signals come from, with their reset.
  function finish(regs, lines, zero) {
    var when = (step ? "step && " : "") + onAt(N - 1);
    return ["  always @(posedge clk) begin", "    if (reset) " + zero, "    else if (" + when + ") " +
      (lines.length > 1 ? "begin" : lines[0])].concat(lines.length > 1 ? lines.map(function (l) { return "      " + l; }).concat(["    end"]) : [], ["  end"]);
  }
  L = L.concat(products);
  if (S.length) {
    L = L.concat(Wizard.comment("  ", ["Each step's registers, whose values count only when their bit of on is 1."]));
    L = L.concat(clocked(S, step));
  }
  if (d.valid) ctl.push("p_valid <= " + onAt(N - 1) + ";");
  if (!inBlock) {
    if (fin.length > 1) ctl = ctl.concat(["if (" + onAt(N - 1) + ") begin"], fin.map(function (l) { return "  " + l; }), ["end"]);
    else ctl.push("if (" + onAt(N - 1) + ") " + fin[0]);
  }
  L = L.concat(Wizard.comment("  ", ["What reset clears: on" + (inBlock ? "" : ", p") + (d.valid ? ", p_valid" : "") + (d.split && d.acc ? ", total_lo" : "") + "."]));
  L.push("  always @(posedge clk) begin", "    if (reset) begin", "      on <= " + zeroOf(N - 1) + ";");
  if (!inBlock) L.push("      p <= " + zeroOf(PW) + ";");
  if (d.valid) L.push("      p_valid <= 1'b0;");
  if (d.split && d.acc) L.push("      total_lo <= " + zeroOf(d.lowBits + 1) + ";");
  L.push("    end else " + (step ? "if (step) " : "") + "begin");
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
  var port = d.aMode === "port", step = d.hold ? "step" : "";
  var pw = four ? 2 : 1, P = function (v) { return pw + "'d" + v; };
  if (d.hold) {
    add(["step is 1 when the work can go on: no result waits to be taken."]);
    L.push(wireDecl(1, "step", "!p_valid || p_ready"));
  }
  add(["part is the step of the multiply under way, 0 to " + last + ", while busy is 1.",
    "New numbers are taken when nothing is under way, or in its last step."]);
  L.push(regDecl(1, "busy"), regDecl(pw, "part"));
  L.push(wireDecl(1, "free", "!busy || part == " + P(last)));
  L.push("  assign ready = " + (step ? "step && " : "") + "free;");
  add(["The numbers taken" + (d.hasC && d.cMode === "port" ? ", c included." : ".")]);
  if (port) L.push(regDecl(d.wa, "ra"));
  L.push(regDecl(d.wb, "rb"));
  var S = [], T = [];
  if (port) T.push("ra <= a;");
  T.push("rb <= b;");
  if (d.cMode === "port") { L.push(regDecl(d.W, "rc")); T.push("rc <= c;"); }
  if (d.acc) { L.push(regDecl(1, "rclear")); T.push("rclear <= clear;"); }
  // Each number as two parts of k bits.
  var bits = function (net, w, parts, s) { return parts > 1 ? widen(net, w, ew, s) : widen(net, w, k, s); };
  add(["x and y are the parts to multiply now, " + k + " bits each: the low part, then the high one."]);
  var sel = function (nm, net, w, parts, s, bit) {
    if (parts === 1) { L.push(wireDecl(k, nm, bits(net, w, 1, s))); return; }
    L.push(wireDecl(ew, net + "_x", bits(net, w, 2, s)));
    L.push(wireDecl(k, nm, bit + " ? " + bitsAt(net + "_x", ew - 1, k) + " : " + bitsAt(net + "_x", k - 1, 0)));
  };
  sel("x", port ? "ra" : "a", d.wa, d.partsA, d.sa, four ? "part[0]" : "part");
  sel("y", "rb", d.wb, d.partsB, d.sb, four ? "part[1]" : "part");
  // Signed when it's the high part of a signed number.
  var hiA = !d.sa ? "1'b0" : d.partsA === 1 ? "x[" + (k - 1) + "]" : (four ? "part[0]" : "part") + " && x[" + (k - 1) + "]";
  var hiB = !d.sb ? "1'b0" : d.partsB === 1 ? "y[" + (k - 1) + "]" : (four ? "part[1]" : "part") + " && y[" + (k - 1) + "]";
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
    L = L.concat(mac16(d, 1, { x: "x", y: "y", out: "m", ce: step || undefined }));
    L.push("`else");
    L.push(regDecl(16, "rx"), regDecl(16, "ry"), regDecl(32, "rm"));
    L = L.concat(clocked(["rx <= x;", "ry <= y;", "rm <= rx * ry;"], step));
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
    if (d.guard) L = L.concat(bitRegisters([{ n: "m", w: fw, text: "rx * ry" }], s, step));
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
    var c = addend(d, "rc", PW);
    if (d.cMode === "port") {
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
  S.push("if (enable && free) begin");
  T.forEach(function (t) { S.push("  " + t); });
  S.push("end");
  add(["Each step's registers."]);
  L = L.concat(clocked(S, step));
  add(["What reset clears."]);
  L.push("  always @(posedge clk) begin", "    if (reset) begin", "      busy <= 1'b0;", "      part <= " + P(0) + ";");
  for (i = 1; i <= D; i++) L.push("      on_" + i + " <= 1'b0;");
  L.push("      p <= " + Wizard.dec(0, PW) + ";");
  if (d.valid) L.push("      p_valid <= 1'b0;");
  L.push("    end else " + (step ? "if (step) " : "") + "begin");
  L.push("      if (free) busy <= enable;");
  L.push("      part <= " + (four ? "busy ? part + 2'd1 : 2'd0" : "busy && !part") + ";");
  L.push("      on_1 <= busy;");
  for (i = 2; i <= D; i++) L.push("      on_" + i + " <= on_" + (i - 1) + ";");
  if (d.valid) L.push("      p_valid <= " + end + ";");
  L.push("      if (" + end + ") p <= next;");
  L.push("    end", "  end");
  return L;
}

var wizard = new DspWizard();
