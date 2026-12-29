// Internal Oscillator Wizard: a clock from the FPGA's own oscillator, with no
// external clock and no pin.

// Each FPGA's oscillator: its cell; the frequencies it makes, in MHz, or
// `base`, the frequency its divider starts from; `tolerance`, how far the
// real frequency may be off, in percent, over the whole temperature range of
// the vendor's datasheet; and `start`, the frequency the form starts with.

// Lattice FPGA-DS-02008 (iCE40 UltraPlus) and FPGA-DS-02028 (iCE40 Ultra).
// 10 kHz is SB_LFOSC's, whose tolerance is 10%.
var HF_LF = { cell: "SB_HFOSC", mhz: [48, 24, 12, 6, 0.01], tolerance: 20, start: 12 };
// Lattice FPGA-TN-02200 and FPGA-DS-02012 (ECP5).
var ECP5 = { cell: "OSCG", base: 310, tolerance: 20, start: 10 };
// Gowin UG286 and each device's datasheet, by packer device: gowin_pack
// builds only these. The GW1NS-4's includes its C7 speed grade's 260 MHz.
var GOWIN = {
  "GW1N-1": { cell: "OSCH", base: 240, tolerance: 10, start: 12 },
  "GW1NZ-1": { cell: "OSCZ", base: 250, tolerance: 20, start: 12.5 },
  "GW1N-4": { cell: "OSC", base: 210, tolerance: 12.5, start: 10.5 },
  "GW1NS-4": { cell: "OSCZ", base: 250, tolerance: 15, start: 12.5 },
  "GW1N-9": { cell: "OSC", base: 250, tolerance: 10, start: 12.5 },
  "GW1N-9C": { cell: "OSC", base: 250, tolerance: 10, start: 12.5 },
  "GW2A-18": { cell: "OSC", base: 250, tolerance: 20, start: 12.5 },
  "GW2A-18C": { cell: "OSC", base: 250, tolerance: 20, start: 12.5 }
};
// Xilinx DS181, DS189 (CFGMCLK); the Zynq-7000's datasheet doesn't give it.
// Its one frequency is fixed, so its boards' forms have no Frequency field
// (wizard.json's families).
var XC7 = { cell: "STARTUPE2", mhz: [65], tolerance: 50, start: 65 };

// The FPGA's oscillator, or null.
function oscillatorOf(context) {
  var f = context.fpga.family;
  if (f === "ice40") return /^(up|u)\dk$/.test(context.fpga.nextpnr_device) ? HF_LF : null;
  if (f === "ecp5") return ECP5;
  if (f === "gw1n" || f === "gw2a") return GOWIN[context.fpga.packer_device] || null;
  if (f === "artix7" || f === "spartan7" || f === "zynq7000") return XC7;
  return null;
}

// The frequencies it makes, highest first: { mhz, div }, where div is the
// divider, when it has one: 2 to 128, only even ones on Gowin.
function choicesOf(osc) {
  if (osc.mhz) return osc.mhz.map(function (m) { return { mhz: m, div: null }; });
  var out = [];
  for (var d = 2; d <= 128; d += osc.cell === "OSCG" ? 1 : 2) out.push({ mhz: osc.base / d, div: d });
  return out;
}

// A frequency as the form and the code show it, in MHz.
function shown(mhz) { return Number(mhz.toFixed(3)); }

// One of the FPGA's cells, its parameters and ports lined up as Verible
// lines them up.
function cellLines(cell, name, params, conns) {
  function list(items) {
    var width = Math.max.apply(null, items.map(function (i) { return i[0].length; }));
    return items.map(function (i, n) {
      return "      ." + Wizard.pad(i[0], width) + "(" + i[1] + ")" + (n < items.length - 1 ? "," : "");
    });
  }
  if (!params.length) return ["  " + cell + " " + name + " ("].concat(list(conns), ["  );"]);
  return ["  " + cell + " #("].concat(list(params), ["  ) " + name + " ("], list(conns), ["  );"]);
}

// The lines that put the oscillator on clk.
function oscillatorLines(osc, c, context) {
  switch (osc.cell) {
    case "SB_HFOSC":
      if (c.mhz === 0.01) {
        return cellLines("SB_LFOSC", "osc_i", [], [["CLKLFPU", "1'b1"], ["CLKLFEN", "1'b1"], ["CLKLF", "clk"]]);
      }
      // The trim inputs act only with TRIM_EN, and the iCE40 Ultra's have no
      // wires for nextpnr to tie them to.
      var trim = [];
      for (var t = 0; t < 10; t++) trim.push(["TRIM" + t, ""]);
      return cellLines("SB_HFOSC", "osc_i",
        c.mhz === 48 ? [] : [["CLKHF_DIV", { 24: '"0b01"', 12: '"0b10"', 6: '"0b11"' }[c.mhz]]],
        [["CLKHFPU", "1'b1"], ["CLKHFEN", "1'b1"], ["CLKHF", "clk"]].concat(trim));
    case "OSCG":
      return cellLines("OSCG", "osc_i", [["DIV", String(c.div)]], [["OSC", "clk"]]);
    case "STARTUPE2":
      return ["  wire cfgmclk;  // The oscillator, before the clock buffer"].concat(
        cellLines("STARTUPE2", "osc_i", [], [
          ["CFGCLK", ""], ["CFGMCLK", "cfgmclk"], ["EOS", ""], ["PREQ", ""], ["CLK", "1'b0"], ["GSR", "1'b0"],
          ["GTS", "1'b0"], ["KEYCLEARB", "1'b1"], ["PACK", "1'b0"], ["USRCCLKO", "1'b0"], ["USRCCLKTS", "1'b1"],
          ["USRDONEO", "1'b1"], ["USRDONETS", "1'b1"]
        ]),
        cellLines("BUFG", "osc_bufg", [], [["I", "cfgmclk"], ["O", "clk"]]));
    default:
      // Through BUFG, or the clock isn't on the FPGA's clock wiring.
      var params = [["FREQ_DIV", String(c.div)]];
      if (osc.cell === "OSC") params.push(["DEVICE", '"' + context.fpga.packer_device + '"']);
      return ["  wire osc;  // The oscillator, before the clock buffer"].concat(
        cellLines(osc.cell, "osc_i", params,
          osc.cell === "OSCZ" ? [["OSCEN", "1'b1"], ["OSCOUT", "osc"]] : [["OSCOUT", "osc"]]),
        cellLines("BUFG", "osc_bufg", [], [["I", "osc"], ["O", "clk"]]));
  }
}

class OscillatorWizard extends Wizard {
  available(context) {
    return oscillatorOf(context) ? null : "The " + context.fpga.part_number + " has no oscillator of its own.";
  }

  defaults(context) {
    var osc = oscillatorOf(context);
    return osc ? { frequency_mhz: osc.start } : {};
  }

  // Without a frequency, it's a module for Xilinx.
  summary(values, definition) {
    return super.summary(values, definition) || freqText(XC7.start * 1e6);
  }

  run(params, context) {
    var why = this.available(context);
    if (why) return { error: why };
    var name = params.module_name;
    var bad = Wizard.badName("module name", name);
    if (bad) return { error: bad };
    var osc = oscillatorOf(context);
    var asked = osc === XC7 ? osc.start : Number(params.frequency_mhz);
    if (!(asked > 0)) return { error: "The frequency must be a number above 0 MHz." };
    var choices = choicesOf(osc);
    // The closest by ratio, so 1 MHz is nearer to 6 MHz than to 10 kHz.
    function off(c) { return Math.abs(Math.log(c.mhz / asked)); }
    var best = 0;
    choices.forEach(function (c, i) { if (off(c) < off(choices[best])) best = i; });
    var c = choices[best];
    var exact = shown(c.mhz) === shown(asked);
    var hz = c.mhz * 1e6;
    var text = freqText(shown(c.mhz) * 1e6);
    var tolerance = c.mhz === 0.01 ? 10 : osc.tolerance;
    var low = c.mhz * (1 - tolerance / 100), high = c.mhz * (1 + tolerance / 100);
    var slowest = freqText(Number(low.toPrecision(3)) * 1e6), fastest = freqText(Number(high.toPrecision(3)) * 1e6);

    var xilinx = osc.cell === "STARTUPE2";
    var L = ["`timescale 1ns / 1ps", ""].concat(Wizard.describe("Oscillator: clk is about " + text + ", made inside the FPGA.", [
      "It needs no external clock and no pin.",
      "The real frequency is " + slowest + " to " + fastest + ".",
      "It differs from chip to chip and changes with the temperature.",
      "That's fine for LEDs, buttons and delays, not for a UART or video."
    ].concat(xilinx ? [
      "It uses STARTUPE2, as the SPI Flash Wizard's module does: the FPGA has one.",
      "Add this line to the .xdc file, so the build checks its fastest speed:",
      "create_clock -period " + Wizard.fmt(1000 / high, 3) + " [get_nets " + name + "_clk]"
    ] : [])));
    var ports = [["output", "wire", 1, "clk", "About " + text]];
    L.push("module " + name + " (");
    L = L.concat(Wizard.ports(ports));
    L.push(");", "`ifdef SYNTHESIZE");
    L = L.concat(oscillatorLines(osc, c, context));
    L.push("`else");
    L.push("  // In simulation, clk is exactly " + text + ".");
    L.push("  reg sim_clk = 1'b0;  // clk, changing every half period");
    L.push("  always #" + Wizard.fmt(5e8 / hz, 3) + "ns sim_clk = !sim_clk;");
    L.push("  assign clk = sim_clk;");
    L.push("`endif", "endmodule");

    var results = [
      { id: "frequency_mhz", label: "Frequency", value: shown(c.mhz), unit: "MHz", emphasize: !exact },
      { id: "tolerance", label: "Accuracy", value: "± " + tolerance, unit: "%" },
      { id: "range", label: "Real frequency", value: slowest + " to " + fastest }
    ];
    var out = {
      text: Wizard.verible(L), file: name + ".v",
      instantiation: Wizard.wiring(name, ports, "none"),
      results: results, module_name: "oscillator_" + freqTextName(shown(c.mhz) * 1e6)
    };
    // The ones it makes on each side of the frequency asked for.
    if (!exact) {
      var near = choices.filter(function (c, i) {
        return osc.mhz || Math.abs(i - best) <= 1 || (i - best === 2 && c.mhz > asked) || (best - i === 2 && c.mhz < asked);
      }).map(function (c) { return shown(c.mhz); }).sort(function (a, b) { return a - b; });
      out.better_values = [{ parameter: "frequency_mhz", label: "It can make", values: near, unit: "MHz" }];
    }
    return out;
  }
}

var wizard = new OscillatorWizard();
