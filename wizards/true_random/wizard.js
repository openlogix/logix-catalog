// ---------- The True Random Number Wizard ----------

// The noise comes from eight rings: loops that invert a signal, so it turns
// between 0 and 1 by itself, a few hundred million times a second, at moments
// that vary a little. clk samples them; the longer they have run, the less
// anyone can know what it finds.
//
// A plain ring of inverters is a loop of logic, which nextpnr refuses on
// iCE40, Gowin and Xilinx. So each stage here is a pair of flip-flops, one per
// clock edge, whose XOR follows the signal that clocks them. The same code
// builds for every family, with no cell of any. A stage takes its new value
// from the other flip-flop rather than inverting its own, so an edge that a
// flip-flop missed doesn't leave the stage wrong for good.
//
// Measured on an iCESugar v1.5 (12 MHz, 2026-12-27): one ring alone is
// uneven and predictable, but the XOR of eight, 2 and 3 stages long, showed
// no bias and no pattern when sampled every 128 cycles, and hardly any when
// sampled each cycle. Started again and again from rest, the rings' states
// were alike after 3 us and spread evenly after 83 us. So the module waits
// 2^14 cycles before its first number (82 us at 200 MHz), and mixes 256
// samples into each number, eight for each bit of the longest one.

class TrueRandomWizard extends Wizard {
  run(params, context) {
    var name = params.module_name;
    var bad = Wizard.badName("module name", name);
    if (bad) return { error: bad };
    var mode = params.bits_mode || "hard_coded";
    var byParam = mode !== "hard_coded";
    var exW = mode === "required" ? 16 : params.bits;
    if (!(exW >= 1 && exW <= 32 && exW === Math.floor(exW))) {
      return { error: "The numbers have 1 to 32 bits. Choose a number in that range." };
    }
    var w = byParam ? "BITS" : exW;
    var one = !byParam && exW === 1;
    var zero = zeroOf(w);
    var points = [];
    if (mode === "optional") points.push("BITS, the bits of a number, is " + exW + " unless the instantiation sets it.");
    if (mode === "required") points.push("BITS, the bits of a number, has no default: the instantiation sets it.");
    if (byParam) points.push("BITS is 1 to 32.");
    points = points.concat([
      "The numbers differ each time the FPGA starts, and nobody can know them.",
      "When ready is 1, number is a new number, and it stays there.",
      "Set next to 1 for one cycle to use it up and ask for another.",
      "A new number takes up to 256 cycles. While ready is 0, next is ignored.",
      "The first one comes about 16640 cycles after the start or a reset.",
      "error is 1 if the noise stops. Then no new numbers come until it's back.",
      "For 0 to N - 1, multiply number by N and keep the bits above its own.",
      "In simulation, the numbers are the simulator's, the same in each run.",
      "Don't use it for passwords or keys: it isn't tested for that."
    ]);
    var L = Wizard.describe("True random numbers: " + w + (one ? " bit" : " bits") +
      " each, from noise in the FPGA.", points);
    var p = [
      ["input", "wire", 1, "clk", "The clock"],
      ["input", "wire", 1, "reset", "1: stop, and start again"],
      ["input", "wire", 1, "next", "1: ask for another number"],
      ["output", "reg", 1, "ready = 1'b0", "1: number is a new number"],
      ["output", "reg", w, "number = " + zero, "The random number"],
      ["output", "reg", 1, "error = 1'b0", "1: the noise stopped"]
    ];
    if (byParam) {
      L = L.concat(["module " + name + " #(",
        "    parameter integer BITS" + (mode === "optional" ? " = " + exW + "  // " : "  // required, ") + "1 to 32", ") ("]);
    } else {
      L.push("module " + name + " (");
    }
    L = L.concat(Wizard.ports(p));
    L.push(");");
    if (byParam) {
      L = L.concat([
        "  // A BITS out of its range stops the build.",
        "  if (BITS < 1 || BITS > 32) begin : g_bits_check",
        "    $error(\"BITS must be 1 to 32.\");",
        "  end"
      ]);
    }
    L = L.concat([
      "  // count counts the clock cycles, around and around.",
      "  // A number may come each time its low 8 bits are all 1: every 256 cycles.",
      "  reg [13:0] count = 14'd0;",
      "  wire number_time = &count[7:0];",
      "",
      "  reg noise = 1'b0;  // One noisy bit, new in each cycle.",
      "  wire good;  // 1: the noise is there, so numbers may come.",
      "",
      "`ifdef SYNTHESIZE",
      "  // The noise comes from 8 rings. A ring is a loop that inverts a signal, so",
      "  // it turns between 0 and 1 by itself, much faster than clk. Heat makes the",
      "  // moment of each turn vary a little, and that adds up.",
      "  wire [7:0] ring;  // The rings' signals.",
      "  reg  [7:0] run = 8'd0;  // For each ring, 1: it runs. 0: it rests.",
      "  genvar r, s;",
      "  generate",
      "    for (r = 0; r < 8; r = r + 1) begin : g_ring",
      "      // Rings of 2 and 3 stages, so they don't all turn at one speed.",
      "      localparam integer STAGES = 2 + r % 2;",
      "      // Each stage passes its input on, a moment later. It has a flip-flop",
      "      // for each edge of its input: after a rising edge rise and fall differ,",
      "      // after a falling edge they're equal. So rise ^ fall follows the input.",
      "      // keep and clkbuf_inhibit tell the build to leave the signals as they",
      "      // are, and not to give them the FPGA's few clock networks.",
      "      (* keep, clkbuf_inhibit *)",
      "      wire [STAGES-1:0] in;",
      "      wire [STAGES-1:0] out;",
      "      reg  [STAGES-1:0] rise = {STAGES{1'b0}};",
      "      reg  [STAGES-1:0] fall = {STAGES{1'b0}};",
      "      assign out = rise ^ fall;",
      "",
      "      // The last stage's output goes back to the first, inverted by run.",
      "      assign in  = {out[STAGES-2:0], out[STAGES-1] ^ run[r]};",
      "      for (s = 0; s < STAGES; s = s + 1) begin : g_stage",
      "        always @(posedge in[s]) rise[s] <= !fall[s];",
      "        always @(negedge in[s]) fall[s] <= rise[s];",
      "      end",
      "      assign ring[r] = in[0];",
      "    end",
      "  endgenerate",
      "",
      "  // The rings don't follow clk, so their signals go through two registers.",
      "  // noise is 1 when an odd number of them are 1 (^sample).",
      "  reg [7:0] ring_meta = 8'd0;",
      "  reg [7:0] sample = 8'd0;",
      "  always @(posedge clk) begin",
      "    ring_meta <= ring;",
      "    sample    <= ring_meta;",
      "    noise     <= ^sample;",
      "  end",
      "",
      "  // Every 16384 cycles, check that every ring's signal changed. One whose",
      "  // signal didn't rests for 16 cycles, then starts again. The first number",
      "  // waits for the first check, so the noise has time to build up.",
      "  reg [7:0] changed = 8'd0;  // For each ring, 1: it changed since the check.",
      "  reg checked = 1'b0;  // 1: every ring had changed at the last check.",
      "  assign good = checked;",
      "  always @(posedge clk) begin",
      "    if (reset) begin",
      "      run <= 8'd0;",
      "      changed <= 8'd0;",
      "      checked <= 1'b0;",
      "      error <= 1'b0;",
      "    end else if (&count) begin",
      "      run <= changed;",
      "      checked <= &changed;",
      "      error <= !(&changed);",
      "    end else if (count == 14'd15) begin",
      "      run <= 8'd255;",
      "      changed <= 8'd0;",
      "    end else begin",
      "      changed <= changed | (sample ^ ring_meta);",
      "    end",
      "  end",
      "`else",
      "  // A simulator can't show the rings' noise, so it makes numbers of its own.",
      "  // The first number comes after 256 cycles, sooner than on the board.",
      "  assign good = 1'b1;",
      "  always @(posedge clk) noise <= ($random & 1) != 0;",
      "`endif",
      "",
      "  // mix holds 32 bits. In each cycle they move up by one, and the new bit is",
      "  // an XOR of four of them and noise. So after 256 cycles, each bit depends on",
      "  // many noisy ones, and a small unevenness in the noise is gone.",
      "  reg [31:0] mix = 32'd0;",
      "",
      "  always @(posedge clk) begin",
      "    if (reset) begin",
      "      count <= 14'd0;",
      "      mix <= 32'd0;",
      "      ready <= 1'b0;",
      "      number <= " + zero + ";",
      "    end else begin",
      "      count <= count + 14'd1;",
      "      mix <= {mix[30:0], mix[31] ^ mix[21] ^ mix[1] ^ mix[0] ^ noise};",
      "      if (number_time && good && (next || !ready)) begin",
      "        ready <= 1'b1;",
      "        number <= " + (one ? "mix[0]" : "mix[" + (byParam ? "BITS-1" : exW - 1) + ":0]") + ";",
      "      end else if (next) begin",
      "        ready <= 1'b0;",
      "      end",
      "    end",
      "  end",
      "endmodule"
    ]);
    // The instantiation's wires have the example's width.
    var ex = p.map(function (q) { return q[2] === "BITS" ? [q[0], q[1], exW, q[3], q[4]] : q; });
    return {
      text: Wizard.verible(L), file: name + (byParam ? ".sv" : ".v"),
      instantiation: Wizard.wiring(name, ex, null, null, mode === "required" ? [["BITS", exW]] : null),
      // A name that says its size, such as true_random_16bit.
      module_name: byParam ? "true_random" : "true_random_" + w + "bit"
    };
  }
}

var wizard = new TrueRandomWizard();
