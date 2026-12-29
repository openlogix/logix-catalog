// ---------- The SD Card Wizard ----------

// The module talks SPI, which every SD card understands and every FPGA can
// make from plain logic, with the card's checks (CRC) on in both ways.

// SCK's top frequency until the card has started (the SD specification).
var START_HZ = 400000;

// How long a card may take to start, or for a read or a write. The SD
// specification gives it 1 s to start and 0.5 s to write.
var LIMIT_SECONDS = 1.5;

// The lines of `list` without the null ones, which a variant leaves out.
function kept(list) { return list.filter(function (l) { return l !== null; }); }

class SdCardWizard extends Wizard {
  defaults(context) { return Wizard.clockDefaults(context); }

  run(params, context) {
    var name = params.module_name;
    var bad = Wizard.badName("module name", name);
    if (bad) return { error: bad };
    var mhz = params.clock_mhz, asked = params.sck_hz;
    if (!(mhz >= 1)) return { error: "The clock must be 1 MHz or more." };
    if (!(asked >= START_HZ)) return { error: "SCK must be 400 kHz or more." };
    var writes = params.access === "read_write";
    // `w` keeps a line only in the module that writes, `r` only in the one
    // that doesn't.
    var w = function (line) { return writes ? line : null; };
    var r = function (line) { return writes ? null : line; };
    // `a` keeps a line only in the module that takes every card, `b` only in
    // the one that takes just those of 4 GB and up.
    var all = params.cards !== "large";
    var a = function (line) { return all ? line : null; };
    var b = function (line) { return all ? null : line; };
    // The last stage of starting the card.
    var last = all ? "SIZE" : "KIND";
    var hz = mhz * 1e6;
    var fast = Math.max(1, Math.ceil(hz / (2 * asked) - 1e-9));
    var slow = Math.max(fast, Math.ceil(hz / (2 * START_HZ) - 1e-9));
    var real = hz / (2 * fast);
    var limit = Math.ceil(LIMIT_SECONDS * hz);
    var cw = Wizard.bitsFor(slow - 1), tw = Wizard.bitsFor(limit);

    var L = Wizard.describe("SD card: reads " + (writes ? "and writes " : "") + "an SD or microSD card's 512-byte blocks.", kept([
      all ? "It takes SD, SDHC and SDXC cards, of any size." : "It takes SDHC and SDXC cards: 4 GB and up.",
      "It works with blocks by number, not with files.",
      "SCK is up to " + fmtHz(hz / (2 * slow)) + " while the card starts, then " + fmtHz(real) + ".",
      "It starts the card by itself, then sets ready to 1.",
      "With no card, or one it can't use, error is 1 after 1.5 s.",
      "It keeps trying: once a card starts, error is 0 and ready is 1.",
      "To read a block, wait for ready, then set read to 1 for a cycle.",
      w("To write a block, do the same with write."),
      "block is taken then: it may change afterwards.",
      (writes ? "read and write are" : "read is") + " ignored while ready is 0.",
      w("With both at 1, it reads."),
      "A read gives 512 bytes in rd_data, each with rd_valid 1 for a cycle.",
      "They come at least " + 16 * fast + " cycles apart, and can't be paused.",
      w("In a write, hold each byte on wr_data until wr_taken is 1 for it."),
      w("wr_taken is 1 for a cycle, 512 times."),
      "busy is 1 until the read " + (writes ? "or write " : "") + "has ended: then check error.",
      "error is 1 when it failed: don't use the bytes it gave.",
      "After an error it starts the card again.",
      "error then stays 1 until the next read" + (writes ? " or write" : "") + ".",
      "A card taken out is noticed only by the next read" + (writes ? " or write" : "") + ".",
      "While reset is 1, it stops at once. Then it starts the card again.",
      w("A write stopped by reset may leave its block damaged.")
    ]));

    var p = kept([
      ["input", "wire", 1, "clk", Wizard.fmt(mhz, 6) + " MHz"],
      ["input", "wire", 1, "reset", "1: stop, start again"],
      ["input", "wire", 1, "read", "1: read block, if ready"],
      w(["input", "wire", 1, "write", "1: write block, if ready"]),
      ["input", "wire", 32, "block", "The block's number, from 0"],
      ["output", "reg", 8, "rd_data = 8'd0", "The byte read last"],
      ["output", "reg", 1, "rd_valid = 1'b0", "1 for a cycle: rd_data is new"],
      w(["input", "wire", 8, "wr_data", "The next byte to write"]),
      w(["output", "reg", 1, "wr_taken = 1'b0", "1 for a cycle: wr_data taken"]),
      ["output", "reg", 1, "ready = 1'b0", "1: the card has started"],
      ["output", "reg", 1, "busy = 1'b0", "1: reading" + (writes ? " or writing" : "")],
      ["output", "reg", 1, "error = 1'b0", "1: no card, or it failed"],
      ["output", "wire", 1, "cs_n", "The card's CS (DAT3)"],
      ["output", "wire", 1, "sck", "The card's CLK"],
      ["output", "wire", 1, "mosi", "The card's DI (CMD)"],
      ["input", "wire", 1, "miso", "The card's DO (DAT0)"]
    ]);
    L.push("module " + name + " (");
    L = L.concat(Wizard.ports(p));
    L.push(");");
    var c = function (parts) { L = L.concat(Wizard.comment("  ", kept(parts))); };
    var add = function (lines) { L = L.concat(kept(lines)); };

    c([
      "The stages, in the order they're done: each is a command to the card.",
      "WAKE puts the card in SPI mode, and VERSION asks if it's a newer one.",
      "CHECKS turns on its checks of what it gets.",
      "PREFIX and START, again and again, start it.",
      "KIND asks if it's SDHC or SDXC" + (all ? ", or a small card." : "."),
      a("SIZE sets a small card's blocks to 512 bytes. Others always have that."),
      w("STATUS, after a write, asks if it went well."),
      "At READY, there's nothing to do until " + (writes ? "read or write" : "read") + " is 1."
    ]);
    add([
      "  localparam [3:0] WAKE = 4'd0, VERSION = 4'd1, CHECKS = 4'd2, PREFIX = 4'd3,",
      a("    START = 4'd4, KIND = 4'd5, SIZE = 4'd6,"),
      b("    START = 4'd4, KIND = 4'd5,"),
      r("    READY = 4'd8, READ = 4'd9;"),
      w("    STATUS = 4'd7, READY = 4'd8, READ = 4'd9, WRITE = 4'd10;")
    ]);
    c([
      "The phases of a stage.",
      "GAP waits with cs_n high, then SEND sends the command.",
      "ANSWER waits for the card's answer, and MORE gets the rest of it.",
      "TOKEN waits for the mark before the data, then DATA and CHECKSUM.",
      w("RESULT gets the card's answer to the data, and WRITING waits for it."),
      "NEXT ends the stage, and FAILED starts the card again.",
      "IDLE is READY's own phase."
    ]);
    add([
      "  localparam [3:0] FAILED = 4'd0, GAP = 4'd1, SEND = 4'd2, ANSWER = 4'd3,",
      "    MORE = 4'd4, NEXT = 4'd5, IDLE = 4'd6, TOKEN = 4'd7, DATA = 4'd8,",
      r("    CHECKSUM = 4'd9;"),
      w("    CHECKSUM = 4'd9, RESULT = 4'd10, WRITING = 4'd11;")
    ]);
    c([
      "Every register starts at 0, and reset sets them back to 0.",
      "A byte goes out while another comes in, over 8 SCK periods."
    ]);
    add([
      "  reg [3:0] stage = 4'd0;  // The stage, above",
      "  reg [3:0] phase = 4'd0;  // Its phase, above",
      "  reg fast = 1'b0;  // 1 once the card has started: SCK at full speed",
      "  reg " + Wizard.range(cw) + "count = " + Wizard.dec(0, cw) + ";  // Cycles of SCK's half period",
      "  reg [4:0] edges = 5'd0;  // SCK edges left in the byte",
      "  reg level = 1'b0;  // SCK, which flips after each half period",
      "  reg selected = 1'b0;  // 1 while the card listens, cs_n low"
    ]);
    c(["The byte going out, inverted, so it rests at 0 while mosi rests at 1."]);
    add([
      "  reg [7:0] tx_n = 8'd0;",
      "  reg [7:0] rx = 8'd0;  // The byte coming in"
    ]);
    c(["The number the command carries, such as the block's.", "Its next byte is on top."]);
    add([
      "  reg [31:0] argument = 32'd0;",
      "  reg [9:0] left = 10'd0;  // Bytes left in the phase"
    ]);
    if (all) {
      c([
        "A small card, of 2 GB or less, numbers its bytes and not its blocks.",
        "So its number for a block is block * 512.",
        "It has no byte for a block of 2^23 or more: all 1s, which it refuses."
      ]);
      add([
        "  reg small_card = 1'b0;  // 1: the card is a small one",
        "  wire past = |block[31:23];",
        "  wire [31:0] first_byte = past ? 32'hFFFF_FFFF : {block[22:0], 9'd0};"
      ]);
    }
    c([
      "The checksums (CRC) of the command going out and of the data.",
      "They change with every bit, and show a bit that changed on the way."
    ]);
    add([
      "  reg [6:0] crc7 = 7'd0;",
      "  reg [15:0] crc16 = 16'd0;"
    ]);
    c(["Cycles since it began to start the card, or to read" + (writes ? " or write" : "") + ".", "It stops at 1.5 s."]);
    add([
      "  reg " + Wizard.range(tw) + "timer = " + Wizard.dec(0, tw) + ";",
      "  reg keep_error = 1'b0;  // 1: error is about a read" + (writes ? " or write" : "") + ", so it stays",
      "  assign cs_n = !selected;",
      "  assign sck  = level;",
      "  assign mosi = !tx_n[7];",
      "  wire late = timer == " + Wizard.dec(limit, tw) + ";",
      "  wire " + Wizard.range(cw) + "half = fast ? " + Wizard.dec(fast - 1, cw) + " : " + Wizard.dec(slow - 1, cw) + ";",
      w("  wire writing = stage == WRITE;"),
      w("  wire data_bit = writing ? mosi : miso;")
    ]);
    c(["The card's first answer is 0 when all is well, or 1 while it's starting."]);
    add([
      "  wire answer_ok = rx == (stage < START ? 8'd1 : 8'd0);"
    ]);
    c([
      "At each rising edge of clk: while a byte goes, SCK flips every half period.",
      "As it falls, rx takes in miso, and mosi shows the next bit.",
      "The card changes miso only after that: it had a whole period to settle.",
      "Between bytes, the phase says what the next one is.",
      "It's all 1s unless a line below says so: the card takes it as nothing.",
      "The last assignment in a cycle wins."
    ]);
    add([
      "  always @(posedge clk) begin",
      "    rd_valid <= 1'b0;",
      w("    wr_taken <= 1'b0;"),
      "    if (reset) begin",
      "      stage <= WAKE;",
      "      phase <= FAILED;",
      "      fast <= 1'b0;",
      "      count <= " + Wizard.dec(0, cw) + ";",
      "      edges <= 5'd0;",
      "      level <= 1'b0;",
      "      selected <= 1'b0;",
      "      tx_n <= 8'd0;",
      "      rx <= 8'd0;",
      "      argument <= 32'd0;",
      "      left <= 10'd0;",
      a("      small_card <= 1'b0;"),
      "      crc7 <= 7'd0;",
      "      crc16 <= 16'd0;",
      "      timer <= " + Wizard.dec(0, tw) + ";",
      "      keep_error <= 1'b0;",
      "      rd_data <= 8'd0;",
      "      ready <= 1'b0;",
      "      busy <= 1'b0;",
      "      error <= 1'b0;",
      "    end else begin",
      "      if (!late) timer <= timer + " + Wizard.dec(1, tw) + ";",
      "      if (edges != 5'd0) begin",
      "        if (count != half) begin",
      "          count <= count + " + Wizard.dec(1, cw) + ";",
      "        end else begin",
      "          count <= " + Wizard.dec(0, cw) + ";",
      "          edges <= edges - 5'd1;",
      "          level <= !level;",
      "          if (level) begin  // SCK falls",
      "            rx <= {rx[6:0], miso};",
      "            tx_n <= {tx_n[6:0], 1'b0};",
      "            crc7 <= {crc7[5:0], 1'b0} ^ (crc7[6] ^ mosi ? 7'h09 : 7'h00);",
      "            crc16 <= {crc16[14:0], 1'b0} ^",
      "                (crc16[15] ^ " + (writes ? "data_bit" : "miso") + " ? 16'h1021 : 16'h0000);",
      "          end",
      "        end",
      "      end else if (phase == IDLE) begin",
      "        if (read" + (writes ? " || write" : "") + ") begin",
      "          ready <= 1'b0;",
      "          busy <= 1'b1;",
      "          error <= 1'b0;",
      "          keep_error <= 1'b0;",
      "          timer <= " + Wizard.dec(0, tw) + ";",
      a("          argument <= small_card ? first_byte : block;"),
      b("          argument <= block;"),
      r("          stage <= READ;"),
      w("          stage <= read ? READ : WRITE;"),
      "          phase <= GAP;",
      "        end",
      "      end else begin",
      "        // A byte has gone, and rx is the one that came: the next one.",
      "        edges <= 5'd16;",
      "        if (left != 10'd0) left <= left - 10'd1;",
      "        case (phase)",
      "          GAP: begin",
      "            if (left == 10'd0 && stage == READY) begin",
      "              edges <= 5'd0;",
      "              phase <= IDLE;",
      "              ready <= 1'b1;",
      "              busy <= 1'b0;",
      "              if (!keep_error) error <= 1'b0;",
      "            end else if (left == 10'd0) begin",
      "              selected <= 1'b1;",
      "              crc7 <= 7'd0;",
      "              left <= 10'd5;",
      "              phase <= SEND;",
      "              // The command is 0x40 plus its number in the SD specification.",
      "              // argument is 0 here, but for a block's number.",
      "              case (stage)",
      "                WAKE:    tx_n <= ~8'h40;",
      "                VERSION: begin",
      "                  tx_n <= ~8'h48;",
      "                  argument <= 32'h0000_01AA;",
      "                end",
      "                CHECKS: begin",
      "                  tx_n <= ~8'h7B;",
      "                  argument <= 32'd1;",
      "                end",
      "                PREFIX:  tx_n <= ~8'h77;",
      "                START: begin  // It says the module takes SDHC and SDXC",
      "                  tx_n <= ~8'h69;",
      "                  argument <= 32'h4000_0000;",
      "                end",
      "                KIND:    tx_n <= ~8'h7A;",
      a("                SIZE: begin"),
      a("                  tx_n <= ~8'h50;"),
      a("                  argument <= 32'd512;"),
      a("                end"),
      w("                STATUS:  tx_n <= ~8'h4D;"),
      w("                WRITE:   tx_n <= ~8'h58;"),
      "                default: tx_n <= ~8'h51;  // READ",
      "              endcase",
      "            end",
      "          end",
      "          SEND: begin  // The number's 4 bytes, then the checksum",
      "            argument <= {argument[23:0], 8'd0};",
      "            if (left > 10'd1) begin",
      "              tx_n <= ~argument[31:24];",
      "            end else if (left == 10'd1) begin",
      "              tx_n <= ~{crc7, 1'b1};",
      "            end else begin",
      "              left <= 10'd9;",
      "              phase <= ANSWER;",
      "            end",
      "          end",
      "          ANSWER: begin  // It comes within 8 bytes",
      "            if (rx[7]) begin",
      "              if (left == 10'd0) phase <= FAILED;",
      "            end else if (stage == START && rx == 8'd1 && !late) begin",
      "              stage <= CHECKS;  // Still starting: NEXT goes on to PREFIX",
      "              phase <= NEXT;",
      a("            end else if (stage == VERSION && rx == 8'd5) begin"),
      a("              phase <= NEXT;  // An old card doesn't know this command"),
      "            end else if (!answer_ok) begin",
      "              phase <= FAILED;",
      "            end else if (stage == VERSION || stage == KIND) begin",
      "              left <= 10'd3;",
      "              phase <= MORE;",
      w("            end else if (stage == STATUS) begin"),
      w("              left <= 10'd0;"),
      w("              phase <= MORE;"),
      "            end else begin",
      "              phase <= stage < READY ? NEXT : TOKEN;",
      "            end",
      "          end",
      "          MORE: begin",
      "            if (left == 10'd0) phase <= NEXT;",
      "            // The card repeats the number that VERSION sends.",
      "            if (stage == VERSION && left == 10'd0 && rx != 8'hAA) begin",
      "              phase <= FAILED;",
      "            end",
      "            // The first byte's top bits: started, and SDHC or SDXC.",
      a("            if (stage == KIND && left == 10'd3) begin"),
      a("              small_card <= !rx[6];"),
      a("              if (!rx[7]) phase <= FAILED;"),
      a("            end"),
      b("            if (stage == KIND && left == 10'd3 && rx[7:6] != 2'b11) begin"),
      b("              phase <= FAILED;"),
      b("            end"),
      w("            // STATUS's second byte has a bit for each kind of failure."),
      w("            if (stage == STATUS && rx != 8'd0) phase <= FAILED;"),
      "          end",
      "          TOKEN: begin  // The mark is 0xFE, and all 1s is not yet",
      r("            if (rx == 8'hFE) begin"),
      r("              crc16 <= 16'd0;"),
      r("              left <= 9'd511;"),
      r("              phase <= DATA;"),
      r("            end else if (rx != 8'hFF || late) begin"),
      r("              phase <= FAILED;"),
      r("            end"),
      w("            if (writing) begin"),
      w("              tx_n <= ~8'hFE;"),
      w("              left <= 10'd512;"),
      w("              phase <= DATA;"),
      w("            end else if (rx == 8'hFE) begin"),
      w("              crc16 <= 16'd0;"),
      w("              left <= 10'd511;"),
      w("              phase <= DATA;"),
      w("            end else if (rx != 8'hFF || late) begin"),
      w("              phase <= FAILED;"),
      w("            end"),
      "          end",
      "          DATA: begin",
      r("            rd_data <= rx;"),
      r("            rd_valid <= 1'b1;"),
      r("            if (left == 9'd0) begin"),
      r("              left <= 9'd1;"),
      r("              phase <= CHECKSUM;"),
      r("            end"),
      w("            if (!writing) begin"),
      w("              rd_data <= rx;"),
      w("              rd_valid <= 1'b1;"),
      w("            end else if (left != 10'd0) begin"),
      w("              tx_n <= ~wr_data;"),
      w("              wr_taken <= 1'b1;"),
      w("              if (left == 10'd512) crc16 <= 16'd0;"),
      w("            end else begin"),
      w("              tx_n <= ~crc16[15:8];"),
      w("            end"),
      w("            if (left == 10'd0) begin"),
      w("              left <= 10'd1;"),
      w("              phase <= CHECKSUM;"),
      w("            end"),
      "          end",
      "          CHECKSUM: begin  // 2 bytes",
      r("            // With the data's own checksum taken in too, crc16 is 0."),
      r("            if (left == 9'd0) phase <= crc16 == 16'd0 ? NEXT : FAILED;"),
      w("            if (writing) begin"),
      w("              // As crc16 goes out it moves up, so its low byte is on top now."),
      w("              if (left != 10'd0) tx_n <= ~crc16[15:8];"),
      w("              else phase <= RESULT;"),
      w("            end else if (left == 10'd0) begin"),
      w("              // With the data's own checksum taken in too, crc16 is 0."),
      w("              phase <= crc16 == 16'd0 ? NEXT : FAILED;"),
      w("            end"),
      "          end",
      w("          RESULT: begin  // 5 in its low bits: the data came well"),
      w("            if (rx[4:0] == 5'd5) phase <= WRITING;"),
      w("            else if (rx != 8'hFF || late) phase <= FAILED;"),
      w("          end"),
      w("          WRITING: begin  // All 1s once the card has written it"),
      w("            if (rx == 8'hFF) phase <= NEXT;"),
      w("            else if (late) phase <= FAILED;"),
      w("          end"),
      "          NEXT: begin",
      "            selected <= 1'b0;",
      "            left <= 10'd0;",
      "            phase <= GAP;",
      "            if (stage < " + last + ") stage <= stage + 4'd1;",
      w("            else if (stage == WRITE) stage <= STATUS;"),
      "            else stage <= READY;",
      "            if (stage == " + last + ") fast <= 1'b1;",
      "          end",
      "          default: begin  // FAILED, and the first phase after a reset",
      "            // 64 bytes with cs_n high: over 1 ms, for a card just put in.",
      "            selected <= 1'b0;",
      "            left <= 10'd63;",
      "            phase <= GAP;",
      "            stage <= WAKE;",
      "            fast <= 1'b0;",
      "            busy <= 1'b0;",
      "            if (busy || late) begin",
      "              error <= 1'b1;",
      "              timer <= " + Wizard.dec(0, tw) + ";",
      "            end",
      "            if (busy) keep_error <= 1'b1;",
      "          end",
      "        endcase",
      "      end",
      "    end",
      "  end",
      "endmodule"
    ]);
    // Without a write, left counts to 511 only.
    if (!writes) L = L.map(function (l) { return l.replace(/10'd/g, "9'd").replace("[9:0] left", "[8:0] left"); });

    // The board's own card slot, when Logix Catalog describes it.
    var slot = Wizard.resource(context, "sd_card");
    var fixed = {};
    if (slot) {
      fixed = { cs_n: slot.name + "_dat3", sck: slot.name + "_clk", mosi: slot.name + "_cmd", miso: slot.name + "_dat0" };
    }
    // What the slot needs from the design, such as turning on its power.
    var warnings = ((slot && slot.r.requires) || []).map(function (q) {
      return q.type === "drive" ?
        "The board's card slot needs " + q.name + " (" + q.pins.join(", ") + ") driven " + q.level + ": " + q.why :
        "The board's card slot needs this: " + q.text;
    });
    var out = {
      text: Wizard.verible(L), file: name + ".v",
      instantiation: Wizard.wiring(name, p, "clk", fixed),
      results: [{ id: "sck_hz", label: "SCK", value: Number(Wizard.fmt(real, 1)), unit: "Hz" }],
      module_name: "sd_card"
    };
    if (warnings.length) out.warnings = warnings;
    return out;
  }
}

var wizard = new SdCardWizard();
