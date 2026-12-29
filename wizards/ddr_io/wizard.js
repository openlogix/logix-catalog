// DDR I/O Wizard: two bits per clock cycle on each FPGA pin, with the DDR
// registers that the FPGA has at its pins.

// Each family's cells: `out` and `in` are their names; `outDelay` is how many
// clk cycles the output cell takes before a pair of bits starts on the pin,
// after the clk edge it takes them on, and `inDelay` is how many clk edges
// after the one that read rise_data the input cell gives the pair. Measured
// on boards (tools/hardware_tests.py), since the vendors' documents aren't
// clear on them; the iCE40's come from yosys's model of SB_IO.
var ICE40 = { out: "SB_IO", in: "SB_IO", outDelay: 0, inDelay: 0 };
var ECP5 = { out: "ODDRX1F", in: "IDDRX1F", outDelay: 2, inDelay: 1 };
var GOWIN = { out: "ODDR", in: "IDDR", outDelay: 2, inDelay: 1 };
var XC7 = { out: "ODDR", in: "IDDR", outDelay: 0, inDelay: 1 };
var CELLS = {
  ice40: ICE40, ecp5: ECP5, gw1n: GOWIN, gw2a: GOWIN, artix7: XC7, spartan7: XC7, zynq7000: XC7
};

// The output cell of one pin, from the registers rise_q and fall_q. `at` is
// the pin's index in them ("[i]"), or nothing.
function outputCell(cells, at, ind) {
  var pin = "pins" + at, rise = "rise_q" + at, fall = "fall_q" + at;
  switch (cells) {
    case ICE40:
      return cellLines("SB_IO", "ddr_i", [["PIN_TYPE", "6'b010000"]], [
        ["PACKAGE_PIN", pin], ["LATCH_INPUT_VALUE", ""], ["CLOCK_ENABLE", ""], ["INPUT_CLK", ""],
        ["OUTPUT_CLK", "clk"], ["OUTPUT_ENABLE", ""], ["D_OUT_0", rise], ["D_OUT_1", "fall_held" + at],
        ["D_IN_0", ""], ["D_IN_1", ""]
      ], ind);
    case ECP5:
      return cellLines("ODDRX1F", "ddr_i", [], [
        ["SCLK", "clk"], ["RST", "1'b0"], ["D0", rise], ["D1", fall], ["Q", pin]
      ], ind);
    case GOWIN:
      return cellLines("ODDR", "ddr_i", [], [
        ["CLK", "clk"], ["TX", "1'b0"], ["D0", rise], ["D1", fall], ["Q0", pin], ["Q1", ""]
      ], ind);
    default:
      return cellLines("ODDR", "ddr_i", [["DDR_CLK_EDGE", '"SAME_EDGE"']], [
        ["C", "clk"], ["CE", "1'b1"], ["R", "1'b0"], ["S", "1'b0"], ["D1", rise], ["D2", fall], ["Q", pin]
      ], ind);
  }
}

// The input cell of one pin, to the wires rise_in and fall_in.
function inputCell(cells, at, ind) {
  var pin = "pins" + at, rise = "rise_in" + at, fall = "fall_in" + at;
  switch (cells) {
    case ICE40:
      return cellLines("SB_IO", "ddr_i", [], [
        ["PACKAGE_PIN", pin], ["LATCH_INPUT_VALUE", ""], ["CLOCK_ENABLE", ""], ["INPUT_CLK", "clk"],
        ["OUTPUT_CLK", ""], ["OUTPUT_ENABLE", ""], ["D_OUT_0", ""], ["D_OUT_1", ""],
        ["D_IN_0", rise], ["D_IN_1", fall]
      ], ind);
    case ECP5:
      return cellLines("IDDRX1F", "ddr_i", [], [
        ["SCLK", "clk"], ["RST", "1'b0"], ["D", pin], ["Q0", rise], ["Q1", fall]
      ], ind);
    case GOWIN:
      return cellLines("IDDR", "ddr_i", [], [["CLK", "clk"], ["D", pin], ["Q0", rise], ["Q1", fall]], ind);
    default:
      return cellLines("IDDR", "ddr_i", [["DDR_CLK_EDGE", '"SAME_EDGE_PIPELINED"']], [
        ["C", "clk"], ["CE", "1'b1"], ["R", "1'b0"], ["S", "1'b0"], ["D", pin], ["Q1", rise], ["Q2", fall]
      ], ind);
  }
}

// A cell for each pin: one, or a loop.
function perPin(n, cell) {
  if (n === 1) return cell("", "  ");
  return ["  genvar i;", "  for (i = 0; i < " + n + "; i = i + 1) begin : g_pin"].concat(cell("[i]", "    "), ["  end"]);
}

function cyclesText(n) { return n + " clk cycle" + (n === 1 ? "" : "s"); }

class DdrIoWizard extends Wizard {
  // "1 pin", not "1 pins".
  summary(values, definition) {
    return super.summary(values, definition).replace(/\b1 pins$/, "1 pin");
  }

  run(params, context) {
    var name = params.module_name;
    var bad = Wizard.badName("module name", name);
    if (bad) return { error: bad };
    var n = params.pins;
    if (!(n >= 1 && n <= 32 && n === Math.floor(n))) return { error: "The pins must be a whole number from 1 to 32." };
    var output = params.direction !== "input";
    var cells = CELLS[context.fpga.family];
    var delay = output ? cells.outDelay + 1 : cells.inDelay + 1;
    var warnings = [];
    if (!output && cells === ICE40) {
      warnings.push("In your top module, declare the " + (n > 1 ? "ports for these pins" : "port for this pin") +
        " as inout, not input: with input, the build fails on iCE40 FPGAs.");
    }
    var made = (output ? this.output : this.input)(name, n, cells, delay);
    var ports = made.ports;
    return {
      text: Wizard.verible(["`timescale 1ns / 1ps", ""].concat(made.lines)), file: name + ".v",
      instantiation: Wizard.wiring(name, ports),
      results: [
        { id: "bits", label: "Bits per clk cycle", value: 2 * n },
        { id: "delay", label: "Delay", value: delay, unit: delay === 1 ? "clk cycle" : "clk cycles" }
      ],
      warnings: warnings,
      module_name: (output ? "ddr_output" : "ddr_input") + (n > 1 ? "_" + n : "")
    };
  }

  output(name, n, cells, delay) {
    var r = Wizard.range(n), zero = Wizard.dec(0, n);
    var many = n > 1;
    var pin = many ? "each pin" : "the pin";
    var ports = [
      ["input", "wire", 1, "clk", "Changes the pins on both edges"],
      ["input", "wire", 1, "reset", "1: send 0s"],
      ["input", "wire", n, "rise_data", "Sent first, from clk's rising edge"],
      ["input", "wire", n, "fall_data", "Sent next, from clk's falling edge"],
      ["output", "wire", n, "pins", many ? "To FPGA pins" : "To an FPGA pin"]
    ];
    var L = Wizard.describe("DDR output: sends two bits per clk cycle on " + (many ? "each of " + n + " pins." : "a pin."), [
      "It takes rise_data and fall_data on every rising edge of clk.",
      "They start on " + (many ? "the pins " : "the pin ") + cyclesText(delay) + " later.",
      "rise_data is on " + pin + " while clk is 1, then fall_data while clk is 0.",
      "To send clk itself out, set rise_data to " + (many ? "1s" : "1") + " and fall_data to " + (many ? "0s." : "0."),
      "Connect pins only to FPGA pins: the registers used are the pins' own."
    ]);
    L.push("module " + name + " (");
    L = L.concat(Wizard.ports(ports));
    L.push(");",
      "  // The next bits to send, taken together.",
      "  reg " + r + "rise_q = " + zero + ";",
      "  reg " + r + "fall_q = " + zero + ";",
      "  always @(posedge clk) begin",
      "    if (reset) begin",
      "      rise_q <= " + zero + ";",
      "      fall_q <= " + zero + ";",
      "    end else begin",
      "      rise_q <= rise_data;",
      "      fall_q <= fall_data;",
      "    end",
      "  end");
    if (cells === ICE40) {
      L.push("",
        "  // fall_q a cycle later: the pin takes it on clk's falling edge.",
        "  reg " + r + "fall_held = " + zero + ";",
        "  always @(posedge clk) fall_held <= fall_q;");
    }
    L.push("", "`ifdef SYNTHESIZE",
      many ? "  // Each pin's own DDR register." : "  // The pin's own DDR register.");
    L = L.concat(perPin(n, function (at, ind) { return outputCell(cells, at, ind); }));
    L.push("`else", "  // In simulation, the same with plain registers.");
    var rise = "rise_q", fall = "fall_q";
    if (cells.outDelay) {
      var held = [], moves = [];
      for (var d = 1; d <= cells.outDelay; d++) {
        held.push("  reg " + r + "sim_rise_" + d + " = " + zero + ";", "  reg " + r + "sim_fall_" + d + " = " + zero + ";");
        moves.push("    sim_rise_" + d + " <= " + rise + ";", "    sim_fall_" + d + " <= " + fall + ";");
        rise = "sim_rise_" + d;
        fall = "sim_fall_" + d;
      }
      L.push("  // The FPGA's registers take " + cyclesText(cells.outDelay) + " more.");
      L = L.concat(held, ["  always @(posedge clk) begin"], moves, ["  end"]);
    }
    var ice = cells === ICE40;
    L.push("  reg " + r + "sim_pins = " + zero + ";");
    if (!ice) L.push("  reg " + r + "sim_next = " + zero + ";  // The bits for clk's falling edge");
    L.push("  always @(posedge clk or negedge clk) begin",
      "    if (clk) begin",
      "      sim_pins <= " + rise + ";");
    if (!ice) L.push("      sim_next <= " + fall + ";");
    L.push("    end else begin",
      "      sim_pins <= " + (ice ? "fall_held" : "sim_next") + ";",
      "    end", "  end",
      "  assign pins = sim_pins;", "`endif", "endmodule");
    return { ports: ports, lines: L };
  }

  // On iCE40, pins is an inout: when the top module's port is an input and the
  // SB_IO is in a module below it, yosys (synth_ice40, seen in the OSS CAD
  // Suite of 2026-12) takes the SB_IO's pin for a loop, ties it to 0, and
  // nextpnr stops: "multiply driven".
  input(name, n, cells, delay) {
    var r = Wizard.range(n), zero = Wizard.dec(0, n);
    var many = n > 1;
    var ice = cells === ICE40;
    var ports = [
      ["input", "wire", 1, "clk", "Reads the pins on both edges"],
      ["input", "wire", 1, "reset", "1: both outputs are 0"],
      [ice ? "inout" : "input", "wire", n, "pins", many ? "From FPGA pins" : "From an FPGA pin"],
      ["output", "reg", n, "rise_data = " + zero, "Read on clk's rising edge"],
      ["output", "reg", n, "fall_data = " + zero, "Read on its next falling edge"]
    ];
    var L = Wizard.describe("DDR input: reads two bits per clk cycle from " + (many ? "each of " + n + " pins." : "a pin."), [
      "rise_data and fall_data change together, on every rising edge of clk.",
      "They are the levels read on a rising edge and the falling edge after it.",
      "They appear " + cyclesText(delay) + " after that rising edge.",
      (many ? "Each pin's" : "The pin's") + " level must be steady around both edges of clk.",
      "Connect pins only to FPGA pins: the registers used are the pins' own."
    ].concat(ice ? ["Make the top module's port inout, not input, or the build fails."] : []));
    L.push("module " + name + " (");
    L = L.concat(Wizard.ports(ports));
    L.push(");");
    L.push("  wire " + r + "rise_in;  // Read on clk's rising edge",
      "  wire " + r + "fall_in;  // Read on clk's falling edge",
      "  always @(posedge clk) begin",
      "    if (reset) begin",
      "      rise_data <= " + zero + ";",
      "      fall_data <= " + zero + ";",
      "    end else begin",
      "      rise_data <= rise_in;",
      "      fall_data <= fall_in;",
      "    end",
      "  end", "", "`ifdef SYNTHESIZE",
      many ? "  // Each pin's own DDR register." : "  // The pin's own DDR register.");
    L = L.concat(perPin(n, function (at, ind) { return inputCell(cells, at, ind); }));
    L.push("`else", "  // In simulation, the same with plain registers.",
      "  reg " + r + "sim_rise = " + zero + ";",
      "  reg " + r + "sim_fall = " + zero + ";",
      "  always @(posedge clk) sim_rise <= pins;",
      "  always @(negedge clk) sim_fall <= pins;");
    if (cells.inDelay) {
      L.push("  // The FPGA's registers give both together, on clk's next rising edge.",
        "  reg " + r + "sim_rise_1 = " + zero + ";",
        "  reg " + r + "sim_fall_1 = " + zero + ";",
        "  always @(posedge clk) begin",
        "    sim_rise_1 <= sim_rise;",
        "    sim_fall_1 <= sim_fall;",
        "  end",
        "  assign rise_in = sim_rise_1;",
        "  assign fall_in = sim_fall_1;");
    } else {
      L.push("  assign rise_in = sim_rise;", "  assign fall_in = sim_fall;");
    }
    L.push("`endif", "endmodule");
    return { ports: ports, lines: L };
  }
}

var wizard = new DdrIoWizard();
