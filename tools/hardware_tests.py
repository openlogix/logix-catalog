"""The Wizards' hardware tests, other than the counter's (hardware_test.py).

Each test design checks the module itself where the debugger is too slow
(it reads a few times a millisecond): small counters and latches on clk,
which the debugger then reads.
"""

import re
import time


def measure(sig, p, bits=24):
    """Verilog that measures sig: {p}_period (cycles between rising edges),
    {p}_highs (cycles high in that period) and {p}_edges (rising edges)."""
    z = f"{bits}'d0"
    return f"""
  reg {p}_prev = 1'b0;
  reg [{bits - 1}:0] {p}_cyc = {z}, {p}_high = {z};
  reg [{bits - 1}:0] {p}_period = {z}, {p}_highs = {z};
  reg [7:0] {p}_edges = 8'd0;
  always @(posedge clk) begin
    {p}_prev <= {sig};
    if ({sig} && !{p}_prev) begin
      {p}_period <= {p}_cyc + 1'b1;
      {p}_highs  <= {p}_high + 1'b1;
      {p}_cyc    <= {z};
      {p}_high   <= {z};
      {p}_edges  <= {p}_edges + 8'd1;
    end else begin
      {p}_cyc  <= {p}_cyc + 1'b1;
      {p}_high <= {p}_high + {sig};
    end
  end
"""


def resource(board, kind):
    """The board's first resource of a type, or None."""
    return next((r for r in board["resources"].values()
                 if r["type"] == kind), None)


def more_tests(Test, Fail, Skip, expect, board):
    hz = round(board["mhz"] * 1_000_000)

    def near(what, got, want, tol):
        if abs(got - want) > tol:
            raise Fail(f"{what}: got {got}, expected {want} ± {tol}")

    def wait_for(d, name, want, timeout=2.0):
        end = time.time() + timeout
        while True:
            got = d.get(name)
            if got == want:
                return
            if time.time() > end:
                raise Fail(f"{name}: got {got}, waited for {want}")
            time.sleep(0.01)

    def reset(d, name="reset"):
        d.set(name, 1)
        time.sleep(0.01)
        d.set(name, 0)

    def result(made, label):
        for r in made.get("results", []):
            if r.get("label") == label:
                return r["value"]
        raise Fail(f"no result {label!r}")

    tests = []

    # ---- clock_divider: a tick every millisecond ----
    def check_clock_divider(d, made):
        time.sleep(0.05)
        v = d.read()
        expect("tick period", v["period"], result(made, "Divided by"))
        expect("tick length", v["highs"], 1)
        e1 = v["edges"]
        time.sleep(0.01)
        if d.get("edges") == e1:
            raise Fail("no ticks")
        d.set("reset", 1)
        time.sleep(0.01)
        e1 = d.get("edges")
        time.sleep(0.01)
        expect("ticks while reset", d.get("edges"), e1)
        d.set("reset", 0)
        time.sleep(0.01)
        expect("tick period after reset", d.get("period"),
               result(made, "Divided by"))

    tests.append(Test("clock_divider", "clock_divider", {}, """
  wire clock_divider_reset = 1'b0;
  wire clock_divider_tick;
  clock_divider clock_divider_i (
      .clk  (clk),
      .reset(clock_divider_reset),
      .tick (clock_divider_tick)
  );
""" + measure("clock_divider_tick", "m"),
        watch=[("m_period", "period"), ("m_highs", "highs"),
               ("m_edges", "edges")],
        drive=[("clock_divider_reset", "reset")],
        check=check_clock_divider))

    # ---- reset_gen: reset high for 16 cycles at the start ----
    def check_reset_gen(d, made):
        v = d.read()
        expect("reset cycles", v["cycles"], result(made, "Reset"))
        expect("reset now", v["reset"], 0)

    tests.append(Test("reset_gen", "reset_gen", {}, """
  wire reset_gen_reset;
  reset_gen reset_gen_i (
      .clk  (clk),
      .reset(reset_gen_reset)
  );
  reg [7:0] cycles = 8'd0;
  always @(posedge clk) if (reset_gen_reset && cycles != 8'hff) cycles <= cycles + 8'd1;
""", watch=[("cycles", "cycles"), ("reset_gen_reset", "reset")], drive=[],
        check=check_reset_gen))

    # ---- oscillator: measured by the board's clock, which counts how many
    # times the oscillator, divided by 32, goes up in 2^22 of its cycles ----
    def check_oscillator(d, made):
        mhz = result(made, "Frequency")
        time.sleep(3 * (1 << 22) / hz)
        got = d.get("ups") * 32 * hz / (1 << 22) / 1_000_000
        tolerance = float(result(made, "Accuracy").strip("± "))
        print(f"      clk {got:.3f} MHz, {(got / mhz - 1) * 100:+.1f}% "
              f"from {mhz} MHz (± {tolerance:g}%)")
        if abs(got - mhz) > mhz * tolerance / 100:
            raise Fail(f"clk: {got:.3f} MHz, expected {mhz} ± {tolerance:g}%")

    osc_body = """
  wire oscillator_clk;
  oscillator oscillator_i (.clk(oscillator_clk));
  reg [4:0] osc_div = 5'd0;
  always @(posedge oscillator_clk) osc_div <= osc_div + 5'd1;
  reg [2:0] osc_sync = 3'd0;
  reg [21:0] window = 22'd0;
  reg [23:0] count = 24'd0, ups = 24'd0;
  always @(posedge clk) begin
    osc_sync <= {osc_sync[1:0], osc_div[4]};
    window <= window + 22'd1;
    if (window == 22'd0) begin
      ups <= count;
      count <= 24'd0;
    end else if (osc_sync[2:1] == 2'b01) count <= count + 24'd1;
  end
"""
    tests.append(Test("oscillator", "oscillator", {}, osc_body,
                      watch=[("ups", "ups")], drive=[],
                      check=check_oscillator))

    # ---- ddr_output, ddr_input, ddr_loop: a pin that the FPGA drives and
    # reads itself, so no wire is needed. On iCE40, whose DDR registers are in
    # the pin's own cell, it takes two pins and a wire: PMOD2's pins 1 and 7
    # on the iCESugar v1.5. They run on slow_clk, clk / 32 (ddr_loop's is
    # clk / 4 above 50 MHz), so the way out and back in is short next to half
    # a cycle. ----
    toolchain = board["toolchain"]
    leds = resource(board, "leds")
    pmod = board["resources"].get("pmod2")
    ddr_skip = None
    if toolchain == "ice40":
        ddr_ports = [("output pin_out", [("pin_out", pmod["pins"][0])]),
                     ("inout pin_in", [("pin_in", pmod["pins"][4])])] if pmod else []
        ddr_skip = None if pmod else "no pmod2 for its wire"
        ddr_pad = "  assign pin_out = to_pin;"
        ddr_back = "pin_in"
    else:
        ddr_ports = [("inout pad", [("pad", leds["pins"][0])])] if leds else []
        ddr_skip = None if leds else "no LED, whose pin it uses"
        cell, port, off = {"ecp5": ("BB", "B", "T"), "gowin": ("IOBUF", "IO", "OEN"),
                           "openxc7": ("IOBUF", "IO", "T")}[toolchain]
        ddr_pad = (f"  wire from_pin;\n  {cell} pad_i (.I(to_pin), .{off}(1'b0), "
                   f".O(from_pin), .{port}(pad));")
        ddr_back = "from_pin"
    ddr_in_kind = "inout" if toolchain == "ice40" else "input"

    def ddr_clock(bit):
        buf = {"ice40": "SB_GB slow_i (.USER_SIGNAL_TO_GLOBAL_BUFFER(div[{0}]), "
                        ".GLOBAL_BUFFER_OUTPUT(slow_clk));",
               "ecp5": "DCCA slow_i (.CLKI(div[{0}]), .CE(1'b1), .CLKO(slow_clk));"}.get(
                   toolchain, "BUFG slow_i (.I(div[{0}]), .O(slow_clk));")
        return ("""
  reg [4:0] div = 5'd0;
  always @(posedge clk) div <= div + 5'd1;
  wire slow_clk;
  wire to_pin;
  """ + buf.format(bit) + "\n" + ddr_pad)

    # Two markers: rise_sent is 1 while t is 1, fall_sent while t is 33. Each
    # signal of `nets` is recorded for the 16 cycles that start with t at 1,
    # and with it at 33.
    def ddr_record(nets):
        out = """
  reg [5:0] t = 6'd0;
  reg rise_sent = 1'b0, fall_sent = 1'b0;
  always @(posedge slow_clk) begin
    t <= t + 6'd1;
    rise_sent <= t == 6'd0;
    fall_sent <= t == 6'd32;
  end
"""
        for n in nets:
            out += f"""  reg [15:0] {n}_last = 16'd0, {n}_a = 16'd0, {n}_b = 16'd0;
  always @(posedge slow_clk) begin
    {n}_last <= {{{n}_last[14:0], {n}}};
    if (t == 6'd17) {n}_a <= {n}_last;
    if (t == 6'd49) {n}_b <= {n}_last;
  end
"""
        return out

    def ddr_check(d, wants):
        time.sleep(0.3)
        got = d.read()
        for name, cycle in wants.items():
            bits = f"{got[name]:016b}"
            seen = [i + 1 for i, b in enumerate(bits) if b == "1"]
            expect(f"{name}: the cycles where it's 1", seen, [cycle] if cycle else [])

    def ddr_watch(nets):
        return [(f"{n}_{m}", f"{n}_{m}") for n in nets for m in "ab"]

    # The pin, read by plain flip-flops: its level just before each edge.
    def check_ddr_output(d, made):
        at = 3 + result(made, "Delay")
        ddr_check(d, {"high_a": at, "low_a": 0, "high_b": 0, "low_b": at})

    tests.append(Test("ddr_output", "ddr_io", {}, ddr_clock(4) + ddr_record(["high", "low"]) + f"""
  ddr_output ddr_i (
      .clk      (slow_clk),
      .reset    (1'b0),
      .rise_data(rise_sent),
      .fall_data(fall_sent),
      .pins     (to_pin)
  );
  reg low = 1'b0, high_half = 1'b0, high = 1'b0;
  always @(negedge slow_clk) high_half <= {ddr_back};
  always @(posedge slow_clk) begin
    high <= high_half;
    low <= {ddr_back};
  end
""", watch=ddr_watch(["high", "low"]), drive=[], check=check_ddr_output,
        ports=ddr_ports, skip=ddr_skip))

    # A plain flip-flop drives the pin, changing far from slow_clk's edges:
    # high across a rising edge for the first marker, and a falling edge for
    # the second.
    def check_ddr_input(d, made):
        delay = result(made, "Delay")
        ddr_check(d, {"rise_a": 2 + delay, "fall_a": 0, "rise_b": 0, "fall_b": 1 + delay})

    tests.append(Test("ddr_input", "ddr_io", {"direction": "input", "module_name": "ddr_input"},
                      ddr_clock(4) + ddr_record(["rise", "fall"]) + f"""
  wire rise, fall;
  ddr_input ddr_i (
      .clk      (slow_clk),
      .reset    (1'b0),
      .pins     ({ddr_back}),
      .rise_data(rise),
      .fall_data(fall)
  );
  reg level = 1'b0;
  assign to_pin = level;
  always @(posedge clk) begin
    if (div == 5'd6) level <= rise_sent;
    if (div == 5'd22) level <= fall_sent;
  end
""", watch=ddr_watch(["rise", "fall"]), drive=[], check=check_ddr_input,
        ports=ddr_ports, skip=ddr_skip))

    # Random bits out through one module and back through the other. The
    # input reads each half cycle's bit on the edge that ends it, so
    # rise_data comes back as fall_data, and fall_data as the next pair's
    # rise_data.
    def check_ddr_loop(d, made):
        time.sleep(1)
        got = d.read()
        if got["bits"] < 1000:
            raise Fail(f"only {got['bits']} pairs of bits compared")
        expect("wrong pairs", got["wrong"], 0)
        # Then with the bits sent changed after the copy that they're
        # compared with, so the errors count.
        d.set("spoil", 1)
        time.sleep(0.5)
        if d.get("wrong") < 1000:
            raise Fail("spoiled bits weren't counted as wrong")

    fast = board["mhz"] > 50
    loop_clock = ddr_clock(1) if fast else """
  wire slow_clk = clk;
  wire to_pin;
""" + ddr_pad

    def ddr_loop_body(made):
        # Taken on edge E, on the pin from E + delay, read by the falling edge
        # in that cycle, whose pair is E + delay's.
        out = result(made, "Delay")
        back = {"ice40": 1}.get(toolchain, 2)
        n = out + back
        return loop_clock + f"""
  reg [15:0] lfsr = 16'd1;
  always @(posedge slow_clk) lfsr <= {{lfsr[13:0], lfsr[15:14] ^ lfsr[13:12] ^ {{lfsr[12:11]}} ^ lfsr[10:9]}};
  wire spoil = 1'b0;
  wire rise_back, fall_back;
  ddr_output out_i (
      .clk      (slow_clk),
      .reset    (1'b0),
      .rise_data(lfsr[0] ^ spoil),
      .fall_data(lfsr[1]),
      .pins     (to_pin)
  );
  ddr_input in_i (
      .clk      (slow_clk),
      .reset    (1'b0),
      .pins     ({ddr_back}),
      .rise_data(rise_back),
      .fall_data(fall_back)
  );
  // The bits sent, some cycles ago: rise_was[k] is k + 1 cycles old.
  reg [{n + 2}:0] rise_was = 0, fall_was = 0;
  reg [31:0] bits = 32'd0, wrong = 32'd0;
  always @(posedge slow_clk) begin
    rise_was <= {{rise_was[{n + 1}:0], lfsr[0]}};
    fall_was <= {{fall_was[{n + 1}:0], lfsr[1]}};
    if (bits != 32'hFFFFFFFF) bits <= bits + 32'd1;
    if (bits > 32'd32 && (fall_back != rise_was[{n}] || rise_back != fall_was[{n + 1}])
        && wrong != 32'hFFFFFFFF) wrong <= wrong + 32'd1;
  end
"""

    tests.append(Test("ddr_loop", "ddr_io", {}, ddr_loop_body,
                      watch=[("bits", "bits"), ("wrong", "wrong")], drive=[("spoil", "spoil")],
                      check=check_ddr_loop, ports=ddr_ports, skip=ddr_skip,
                      more=[{"direction": "input", "module_name": "ddr_input"}]))

    # ---- pll: about 48 MHz from the board's clock. On iCE40, with
    # SB_PLL40_PAD, the board's clock drives only the PLL, so the debugger
    # runs on clk_out too (its UART works only if clk_out is within about
    # 2% of what it's told); elsewhere it stays on clk. A counter on
    # clk_out, timed by the host, measures it. ----
    def check_pll(d, made):
        mhz = result(made, "Frequency")
        expect("locked", d.get("locked"), 1)
        v1 = d.read()
        time.sleep(1.0)
        v2 = d.read()
        cycles = (v2["cycles"] - v1["cycles"]) % (1 << 32)
        ms = v2["time_ms"] - v1["time_ms"]
        got = cycles / ms / 1000
        # The host's times are off by a few ms (USB), so 1% over 1 s.
        if abs(got - mhz) > mhz * 0.01:
            raise Fail(f"clk_out: {got:.2f} MHz, expected {mhz}")
        print(f"      clk_out {got:.3f} MHz")

    tests.append(Test("pll", "pll", {}, """
  wire pll_clk_out;
  wire pll_locked;
  pll pll_i (
      .clk_in (clk),
      .clk_out(pll_clk_out),
      .locked (pll_locked)
  );
  reg [31:0] cycles = 32'd0;
  reg locked = 1'b0;
  always @(posedge pll_clk_out) begin
    cycles <= cycles + 32'd1;
    locked <= pll_locked;
  end
""", watch=[("cycles", "cycles"), ("locked", "locked")], drive=[],
        check=check_pll,
        debug_clock=(lambda made: ("pll_clk_out", result(made, "Frequency")))
        if board["family"] == "ice40" else None))

    # ---- pll_normal: the same PLL in a normal build, with no debugger.
    # A transmitter on clk_out sends a line over the board's UART,
    # "<cycles> <locked>\r\n", cycles (8 hex digits) counting clk_out, again
    # and again; the host times the lines, as check_pll does. A line that
    # reads right also says clk_out is within about 2% of what the Wizard
    # says (the baud rate comes from it). ----
    def pll_normal_body(made):
        div = round(result(made, "Frequency") * 1_000_000 / 115_200)
        # Ten lines a second, not a flood: the Tang Nano 9K's BL702 stopped
        # passing on data until it was unplugged after a design sent at full
        # speed with no one reading (macOS, 2026-12-16).
        gap = round(result(made, "Frequency") * 1_000_000 / 10)
        return f"""
  wire pll_clk_out;
  wire pll_locked;
  pll pll_i (
      .clk_in (clk),
      .clk_out(pll_clk_out),
      .locked (pll_locked)
  );
  localparam DIV = {div};
  localparam GAP = {gap};
  reg [31:0] cycles = 32'd0;
  reg [31:0] wait_ = 32'd0;
  reg [31:0] snap = 32'd0;
  reg locked = 1'b0;
  reg [3:0] chr = 4'd0;
  reg [3:0] nbits = 4'd0;
  reg [15:0] baud = 16'd0;
  reg [9:0] sh = 10'd0;
  reg busy = 1'b0;
  wire [3:0] nib = snap[(7 - chr) * 4 +: 4];
  reg [7:0] c;
  always @* begin
    case (chr)
      4'd8: c = 8'h20;
      4'd9: c = locked ? 8'h31 : 8'h30;
      4'd10: c = 8'h0d;
      4'd11: c = 8'h0a;
      default: c = nib < 4'd10 ? 8'h30 + nib : 8'h57 + nib;
    endcase
  end
  always @(posedge pll_clk_out) begin
    cycles <= cycles + 32'd1;
    if (wait_ != 32'd0) begin
      wait_ <= wait_ - 32'd1;
    end else if (!busy) begin
      sh <= {{1'b1, c, 1'b0}};
      busy <= 1'b1;
      baud <= 16'd0;
      nbits <= 4'd0;
    end else if (baud == DIV - 1) begin
      baud <= 16'd0;
      sh <= {{1'b0, sh[9:1]}};
      if (nbits == 4'd9) begin
        busy <= 1'b0;
        if (chr == 4'd11) begin
          chr <= 4'd0;
          wait_ <= GAP;
          snap <= cycles;
          locked <= pll_locked;
        end else chr <= chr + 4'd1;
      end else nbits <= nbits + 4'd1;
    end else baud <= baud + 16'd1;
  end
  assign tx = busy ? sh[0] : 1'b1;
"""

    def check_pll_normal(s, made):
        mhz = result(made, "Frequency")
        # The first second's lines are left out: some USB serial bridges
        # (the Tang Nano 9K's BL702) pass on what they held at first late,
        # which made clk_out read 10% fast.
        start = time.time() + 1.0
        got = [(t, l) for t, l in s.lines(5.0)
               if t > start and re.fullmatch("[0-9a-f]{8} [01]", l)]
        if len(got) < 2:
            raise Fail("no line read from the board's UART (clk_out more "
                       "than about 2% off, or not running)")
        (t1, l1), (t2, l2) = got[0], got[-1]
        expect("locked", int(l2[-1]), 1)
        cycles = (int(l2[:8], 16) - int(l1[:8], 16)) % (1 << 32)
        f = cycles / (t2 - t1) / 1_000_000
        # The host's times are off by a few ms, so 1% over about 4 s.
        if abs(f - mhz) > mhz * 0.01:
            raise Fail(f"clk_out: {f:.2f} MHz, expected {mhz}")
        print(f"      clk_out {f:.3f} MHz")

    uart = resource(board, "uart")
    tests.append(Test(
        "pll_normal", "pll", {}, pll_normal_body, watch=[], drive=[],
        check=check_pll_normal, normal=True,
        ports=[("output tx", [("tx", uart["tx"])])] if uart else [],
        skip=None if uart else "no UART"))

    # ---- fifo and fifo_dual_clock: fill, then empty in order ----
    def fifo_check(prefix_resets):
        def check(d, made):
            for r in prefix_resets:
                d.set(r, 1)
            time.sleep(0.01)
            for r in prefix_resets:
                d.set(r, 0)
            time.sleep(0.01)
            expect("empty after reset", d.get("empty"), 1)
            expect("full after reset", d.get("full"), 0)
            words = []
            for i in range(40):
                if d.get("full"):
                    break
                w = (i * 37 + 11) & 0xFF
                d.set("write_data", w)
                d.pulse("write")
                words.append(w)
            else:
                raise Fail("never full after 40 writes")
            if len(words) not in (16, 17):
                raise Fail(f"full after {len(words)} words, expected 16 or 17")
            expect("empty when full", d.get("empty"), 0)
            for i, w in enumerate(words):
                time.sleep(0.002)
                v = d.read()
                expect(f"empty before word {i}", v["empty"], 0)
                expect(f"word {i}", v["read_data"], w)
                d.pulse("read")
            time.sleep(0.002)
            expect("empty at the end", d.get("empty"), 1)
            expect("full at the end", d.get("full"), 0)
            print(f"      depth {len(words)}")
        return check

    tests.append(Test("fifo", "fifo", {}, """
  wire fifo_reset = 1'b0;
  wire [7:0] fifo_write_data = 8'd0;
  wire fifo_write = 1'b0;
  wire fifo_full;
  wire [7:0] fifo_read_data;
  wire fifo_empty;
  wire fifo_read = 1'b0;
  fifo fifo_i (
      .clk       (clk),
      .reset     (fifo_reset),
      .write_data(fifo_write_data),
      .write     (fifo_write),
      .full      (fifo_full),
      .read_data (fifo_read_data),
      .empty     (fifo_empty),
      .read      (fifo_read)
  );
""", watch=[("fifo_full", "full"), ("fifo_read_data", "read_data"),
            ("fifo_empty", "empty")],
        drive=[("fifo_reset", "reset"), ("fifo_write_data", "write_data"),
               ("fifo_write", "write"), ("fifo_read", "read")],
        check=fifo_check(["reset"])))

    tests.append(Test("fifo_dual_clock", "fifo_dual_clock", {}, """
  wire f_write_reset = 1'b0;
  wire [7:0] f_write_data = 8'd0;
  wire f_write = 1'b0;
  wire f_full;
  wire f_read_reset = 1'b0;
  wire [7:0] f_read_data;
  wire f_empty;
  wire f_read = 1'b0;
  fifo_dual_clock fifo_dual_clock_i (
      .write_clk  (clk),
      .write_reset(f_write_reset),
      .write_data (f_write_data),
      .write      (f_write),
      .full       (f_full),
      .read_clk   (clk),
      .read_reset (f_read_reset),
      .read_data  (f_read_data),
      .empty      (f_empty),
      .read       (f_read)
  );
""", watch=[("f_full", "full"), ("f_read_data", "read_data"),
            ("f_empty", "empty")],
        drive=[("f_write_reset", "write_reset"),
               ("f_read_reset", "read_reset"),
               ("f_write_data", "write_data"), ("f_write", "write"),
               ("f_read", "read")],
        check=fifo_check(["write_reset", "read_reset"])))

    # ---- ram: write words, read them back ----
    def check_ram(d, made):
        addrs = [0, 1, 2, 3, 100, 200, 254, 255]
        val = {a: (a * 7 + 3) & 0xFF for a in addrs}
        for a in addrs:
            d.set("addr", a)
            d.set("write_data", val[a])
            d.pulse("write")
        for a in reversed(addrs):
            d.set("addr", a)
            time.sleep(0.002)
            expect(f"ram[{a}]", d.get("read_data"), val[a])

    tests.append(Test("ram", "ram", {}, """
  wire [7:0] ram_addr = 8'd0;
  wire ram_write = 1'b0;
  wire [7:0] ram_write_data = 8'd0;
  wire [7:0] ram_read_data;
  ram ram_i (
      .clk       (clk),
      .addr      (ram_addr),
      .write     (ram_write),
      .write_data(ram_write_data),
      .read_data (ram_read_data)
  );
""", watch=[("ram_read_data", "read_data")],
        drive=[("ram_addr", "addr"), ("ram_write", "write"),
               ("ram_write_data", "write_data")],
        check=check_ram))

    # ---- rom: the words of rom.hex ----
    rom_words = [(i * 5 + 1) & 0xFF for i in range(256)]

    def check_rom(d, made):
        for a in [0, 1, 2, 77, 128, 254, 255]:
            d.set("addr", a)
            time.sleep(0.002)
            expect(f"rom[{a}]", d.get("data"), rom_words[a])

    tests.append(Test("rom", "rom", {}, """
  wire [7:0] rom_addr = 8'd0;
  wire [7:0] rom_data;
  rom rom_i (
      .clk (clk),
      .addr(rom_addr),
      .data(rom_data)
  );
""", watch=[("rom_data", "data")], drive=[("rom_addr", "addr")],
        check=check_rom,
        extra_files={"rom.hex": "".join(f"{w:02x}\n" for w in rom_words)}))

    # ---- dsp: p = a * b ----
    def check_dsp(d, made):
        for a, b in [(3, 5), (0, 1234), (65535, 65535), (1234, 5678),
                     (40000, 2), (1, 65535)]:
            d.set("a", a)
            d.set("b", b)
            time.sleep(0.002)
            expect(f"{a} * {b}", d.get("p"), a * b)

    tests.append(Test("dsp", "dsp", {}, """
  wire multiplier_reset = 1'b0;
  wire [15:0] multiplier_a = 16'd0;
  wire [15:0] multiplier_b = 16'd0;
  wire [31:0] multiplier_p;
  multiplier multiplier_i (
      .clk  (clk),
      .reset(multiplier_reset),
      .a    (multiplier_a),
      .b    (multiplier_b),
      .p    (multiplier_p)
  );
""", watch=[("multiplier_p", "p")],
        drive=[("multiplier_reset", "reset"), ("multiplier_a", "a"),
               ("multiplier_b", "b")],
        check=check_dsp))

    # ---- dsp: 32 by 32 bits, with several blocks ----
    def check_dsp_wide(d, made):
        for a, b in [(3, 5), (0xFFFFFFFF, 0xFFFFFFFF), (0x10000, 0x10000),
                     (123456789, 987654321), (0x1FFFF, 0xFFFF0001)]:
            d.set("a", a)
            d.set("b", b)
            time.sleep(0.002)
            expect(f"{a} * {b}", d.get("p"), a * b)

    tests.append(Test("dsp_wide", "dsp",
                      {"width_a": 32, "width_b": 32, "optimize": "speed"}, """
  wire [31:0] mul_a = 32'd0;
  wire [31:0] mul_b = 32'd0;
  wire [63:0] mul_p;
  multiplier multiplier_i (
      .clk  (clk),
      .reset(1'b0),
      .a    (mul_a),
      .b    (mul_b),
      .p    (mul_p)
  );
""", watch=[("mul_p", "p")], drive=[("mul_a", "a"), ("mul_b", "b")],
        check=check_dsp_wide))

    # ---- dsp: signed, -3 * B + C, with -3 connected to a ----
    def check_dsp_constant(d, made):
        for b, c in [(5, 100), (-5, 0), (-32768, -1), (32767, 7), (0, -9)]:
            d.set("b", b & 0xFFFF)
            d.set("c", c & 0xFFFFFFFF)
            time.sleep(0.002)
            expect(f"-3 * {b} + {c}", d.get("p"), (-3 * b + c) & 0x1FFFFFFFF)

    tests.append(Test("dsp_constant", "dsp",
                      {"operation": "multiply_add", "b_signed": "yes",
                       "a_signed": "yes", "c_signed": "yes"}, """
  wire [15:0] mul_b = 16'd0;
  wire [31:0] mul_c = 32'd0;
  wire [32:0] mul_p;
  multiplier multiplier_i (
      .clk  (clk),
      .reset(1'b0),
      .a    (-16'sd3),
      .b    (mul_b),
      .c    (mul_c),
      .p    (mul_p)
  );
""", watch=[("mul_p", "p")], drive=[("mul_b", "b"), ("mul_c", "c")],
        check=check_dsp_constant))

    # ---- dsp: signed, A * B - C, with B a parameter and C hard-coded ----
    def check_dsp_params(d, made):
        for a in (0, 1, -1, 1234, -32768, 32767):
            d.set("a", a & 0xFFFF)
            time.sleep(0.002)
            expect(f"{a} * -100 - 70000", d.get("p"), (a * -100 - 70000) & 0x1FFFFFF)

    tests.append(Test("dsp_params", "dsp",
                      {"operation": "multiply_subtract", "a_signed": "yes",
                       "b_mode": "required", "width_b": 8, "b_signed": "yes",
                       "c_mode": "hard_coded", "c": 70000}, """
  wire [15:0] mul_a = 16'd0;
  wire [24:0] mul_p;
  multiplier #(
      .B(-100)
  ) multiplier_i (
      .clk  (clk),
      .reset(1'b0),
      .a    (mul_a),
      .p    (mul_p)
  );
""", watch=[("mul_p", "p")], drive=[("mul_a", "a")],
        check=check_dsp_params))

    # ---- dsp: one block adds up signed 32 by 32 bit products ----
    def check_dsp_total(d, made):
        total, count = 0, 0
        for i, (a, b) in enumerate([(7, 6), (-100000, 100000), (-1, -1),
                                    (2**31 - 1, -2**31), (12345, 678901)]):
            first = i in (0, 3)
            d.set("a", a & 0xFFFFFFFF)
            d.set("b", b & 0xFFFFFFFF)
            d.set("clear", int(first))
            d.pulse("go")
            time.sleep(0.002)
            total = (0 if first else total) + a * b
            count += 1
            expect(f"the total after {a} * {b}", d.get("p"),
                   total & (2**64 - 1))
            expect("results", d.get("count"), count)

    tests.append(Test("dsp_total", "dsp",
                      {"operation": "accumulate", "width_a": 32,
                       "width_b": 32, "a_signed": "yes", "b_signed": "yes",
                       "accumulator_bits": 64, "optimize": "blocks",
                       "enable": "yes", "valid": "yes"}, """
  wire [31:0] mul_a = 32'd0;
  wire [31:0] mul_b = 32'd0;
  wire mul_clear = 1'b0;
  wire mul_go = 1'b0;
  wire mul_ready;
  wire [63:0] mul_p;
  wire mul_valid;
  reg [7:0] mul_count = 8'd0;
  always @(posedge clk) if (mul_valid) mul_count <= mul_count + 8'd1;
  multiplier multiplier_i (
      .clk    (clk),
      .reset  (1'b0),
      .enable (mul_go),
      .a      (mul_a),
      .b      (mul_b),
      .clear  (mul_clear),
      .ready  (mul_ready),
      .p      (mul_p),
      .p_valid(mul_valid)
  );
""", watch=[("mul_p", "p"), ("mul_count", "count")],
        drive=[("mul_a", "a"), ("mul_b", "b"), ("mul_clear", "clear"),
               ("mul_go", "go")], check=check_dsp_total))

    # ---- lookup_table: the gamma curve ----
    def check_lookup(d, made):
        ys = []
        for x in range(256):
            d.set("x", x)
            time.sleep(0.001)
            ys.append(d.get("y"))
        expect("y(0)", ys[0], 0)
        expect("y(14)", ys[14], 0)
        expect("y(15)", ys[15], 1)
        expect("y(255)", ys[255], 255)
        for x in range(1, 256):
            if ys[x] < ys[x - 1]:
                raise Fail(f"y falls at x={x}: {ys[x - 1]} then {ys[x]}")

    tests.append(Test("lookup_table", "lookup_table", {}, """
  wire gamma_8bit_reset = 1'b0;
  wire [7:0] gamma_8bit_x = 8'd0;
  wire [7:0] gamma_8bit_y;
  gamma_8bit gamma_8bit_i (
      .clk  (clk),
      .reset(gamma_8bit_reset),
      .x    (gamma_8bit_x),
      .y    (gamma_8bit_y)
  );
""", watch=[("gamma_8bit_y", "y")],
        drive=[("gamma_8bit_reset", "reset"), ("gamma_8bit_x", "x")],
        check=check_lookup))

    # ---- shift_register (with its shift input) ----
    def check_shift(d, made):
        reset(d)
        expect("data after reset", d.get("data"), 0)
        word = 0xA5
        want = 0
        for i in range(8):
            bit = (word >> (7 - i)) & 1
            d.set("serial_in", bit)
            d.pulse("shift")
            want = ((want << 1) | bit) & 0xFF
            v = d.read()
            expect(f"data after {i + 1} shifts", v["data"], want)
            expect(f"serial_out after {i + 1} shifts", v["serial_out"],
                   want >> 7)
        d.set("serial_in", 1)
        time.sleep(0.01)
        expect("data without shift", d.get("data"), word)

    tests.append(Test("shift_register", "shift_register", {"enable": True}, """
  wire sr_reset = 1'b0;
  wire sr_shift = 1'b0;
  wire sr_serial_in = 1'b0;
  wire [7:0] sr_data;
  wire sr_serial_out;
  shift_register shift_register_i (
      .clk       (clk),
      .reset     (sr_reset),
      .shift     (sr_shift),
      .serial_in (sr_serial_in),
      .data      (sr_data),
      .serial_out(sr_serial_out)
  );
""", watch=[("sr_data", "data"), ("sr_serial_out", "serial_out")],
        drive=[("sr_reset", "reset"), ("sr_shift", "shift"),
               ("sr_serial_in", "serial_in")],
        check=check_shift))

    # ---- test_pattern: the LFSR's sequence, checked by its own checker ----
    def lfsr_next(v):
        fb = 1 ^ (((v >> 7) ^ (v >> 5) ^ (v >> 4) ^ (v >> 3)) & 1)
        return ((v << 1) | fb) & 0xFF

    def check_test_pattern(d, made):
        reset(d)
        seen = set()
        v = d.get("pattern")
        for i in range(20):
            d.pulse("step")
            n = d.get("pattern")
            expect(f"pattern after {v:#04x}", n, lfsr_next(v))
            v = n
        x = d.read()
        expect("checking", x["checking"], 1)
        expect("errors", x["errors"], 0)
        # Steps at full speed: each value checked, still no errors.
        d.set("run", 1)
        time.sleep(0.05)
        d.set("run", 0)
        expect("errors after a run", d.get("errors"), 0)
        # A wrong value.
        d.set("bad", 1)
        d.pulse("step")
        d.set("bad", 0)
        d.pulse("step", 3)
        # A wrong value counts twice: itself, and the value after it.
        e = d.get("errors")
        expect("errors after one wrong value", e, 2)
        # Every value: 255 steps come back to the start.
        v = d.get("pattern")
        for _ in range(255):
            d.pulse("step")
            seen.add(d.get("pattern"))
        expect("pattern after 255 steps", d.get("pattern"), v)
        expect("values seen", len(seen), result(made,
                                                "Values before it repeats"))
        print(f"      errors after one wrong value: {e}")

    tests.append(Test("test_pattern", "test_pattern", {}, """
  wire tp_reset = 1'b0;
  wire tp_step_pulse = 1'b0;
  wire tp_run = 1'b0;
  wire tp_bad = 1'b0;
  wire tp_step = tp_step_pulse | tp_run;
  wire [7:0] tp_pattern;
  wire tp_checking;
  wire tp_mismatch;
  wire [15:0] tp_errors;
  test_lfsr_8bit test_lfsr_8bit_i (
      .clk        (clk),
      .reset      (tp_reset),
      .step       (tp_step),
      .pattern    (tp_pattern),
      .check_valid(tp_step),
      .check_data (tp_pattern ^ {7'd0, tp_bad}),
      .checking   (tp_checking),
      .mismatch   (tp_mismatch),
      .errors     (tp_errors)
  );
""", watch=[("tp_pattern", "pattern"), ("tp_checking", "checking"),
            ("tp_errors", "errors")],
        drive=[("tp_reset", "reset"), ("tp_step_pulse", "step"),
               ("tp_run", "run"), ("tp_bad", "bad")],
        check=check_test_pattern))

    # ---- random: the numbers of some seeds, then how even a dice is ----
    def random_step(x):
        x ^= (x << 13) & 0xFFFFFFFF
        x ^= x >> 17
        return x ^ ((x << 5) & 0xFFFFFFFF)

    def random_numbers(seed, count):
        """The module's first numbers for a seed (16 bits each)."""
        def rot(v, n):
            return ((v << n) | (v >> (16 - n))) & 0xFFFF
        x = 0b1001111000110111 << 16 | seed
        for _ in range(5):
            low = x & 0xFFFF
            x = random_step(x ^ ((rot(low, 5) & rot(low, 11)) << 16))
        numbers = []
        for _ in range(count):
            numbers.append(x >> 16)
            x = random_step(x)
        return numbers

    def check_random(d, made):
        first = random_numbers(0, 1)[0]
        expect("the first number, from power-up", d.get("number"), first)
        for seed in (0, 1, 2, 0xFFFF):
            d.set("seed", seed)
            reset(d)
            for i, want in enumerate(random_numbers(seed, 12)):
                expect(f"seed {seed}, number {i}", d.get("number"), want)
                d.pulse("next")
        # A new seed with no reset changes nothing.
        d.set("seed", 0)
        reset(d)
        d.set("seed", 77)
        expect("number after a new seed alone", d.get("number"), first)
        # At full speed: how often each roll of a dice comes, in 2^20 numbers.
        d.set("run", 1)
        wait_for(d, "done", 1)
        v = d.read()
        rolls = [v[f"roll{i}"] for i in range(6)]
        expect("rolls counted", sum(rolls), 1 << 20)
        for i, n in enumerate(rolls):
            near(f"rolls of {i + 1}", n, (1 << 20) / 6, 1700)
        print(f"      rolls of 1 to 6: {rolls}")

    tests.append(Test("random", "random",
                      {"module_name": "random_16bit", "bits": 16, "seed_mode": "port"}, """
  wire rn_reset = 1'b0;
  wire rn_next_pulse = 1'b0;
  wire rn_run = 1'b0;
  wire [15:0] rn_seed = 16'd0;
  wire [15:0] rn_number;
  reg rn_done = 1'b0;
  reg [20:0] rn_count = 21'd0;
  wire rn_counting = rn_run && !rn_done;
  random_16bit random_16bit_i (
      .clk   (clk),
      .reset (rn_reset),
      .seed  (rn_seed),
      .next  (rn_next_pulse | rn_counting),
      .number(rn_number)
  );
  wire [18:0] rn_product = rn_number * 19'd6;
  reg [2:0] rn_roll = 3'd0;
  reg rn_rolled = 1'b0;
""" + "".join(f"  reg [20:0] rn_roll{i} = 21'd0;\n" for i in range(6)) + """
  always @(posedge clk) begin
    rn_roll   <= rn_product[18:16];
    rn_rolled <= rn_counting;
    if (rn_counting) begin
      rn_count <= rn_count + 21'd1;
      if (rn_count == 21'd1048575) rn_done <= 1'b1;
    end
""" + "".join(f"    if (rn_rolled && rn_roll == 3'd{i}) "
              f"rn_roll{i} <= rn_roll{i} + 21'd1;\n" for i in range(6)) + """
  end
""", watch=[("rn_number", "number"), ("rn_done", "done")] +
        [(f"rn_roll{i}", f"roll{i}") for i in range(6)],
        drive=[("rn_reset", "reset"), ("rn_next_pulse", "next"),
               ("rn_run", "run"), ("rn_seed", "seed")],
        check=check_random))

    # ---- random, a random seed: another sequence after each reset ----
    def check_random_seed(d, made):
        wait_for(d, "seeded", 1)
        firsts = [d.get("number")]
        for _ in range(12):
            reset(d)
            wait_for(d, "seeded", 1)
            firsts.append(d.get("number"))
        # Two of 13 numbers of 32 bits are the same once in 50 million runs.
        expect("different first numbers", len(set(firsts)), len(firsts))
        # From a number to the ones after it, as the generator gives them.
        want = firsts[-1]
        expect("number until next", d.get("number"), want)
        for i in range(8):
            want = random_step(want)
            d.pulse("next")
            expect(f"number {i + 1}", d.get("number"), want)
        expect("seeded, still", d.get("seeded"), 1)

    tests.append(Test("random_seed", "random",
                      {"module_name": "random_32bit", "bits": 32, "seed_mode": "random"}, """
  wire rs_reset = 1'b0;
  wire rs_next_pulse = 1'b0;
  wire rs_seeded;
  wire [31:0] rs_number;
  random_32bit random_32bit_i (
      .clk   (clk),
      .reset (rs_reset),
      .next  (rs_next_pulse),
      .seeded(rs_seeded),
      .number(rs_number)
  );
""", watch=[("rs_number", "number"), ("rs_seeded", "seeded")],
        drive=[("rs_reset", "reset"), ("rs_next_pulse", "next")],
        check=check_random_seed))

    # ---- pwm: duty * 47 cycles high in a period of 256 * 47 ----
    def check_pwm(d, made):
        step = result(made, "Step")
        for duty in (64, 192, 1, 255):
            d.set("duty", duty)
            time.sleep(0.03)
            v = d.read()
            expect(f"period (duty {duty})", v["period"], 256 * step)
            expect(f"high (duty {duty})", v["highs"], duty * step)
        d.set("duty", 0)
        time.sleep(0.01)
        d.pulse("clear")
        time.sleep(0.03)
        expect("out ever high at duty 0", d.get("seen"), 0)

    tests.append(Test("pwm", "pwm", {}, """
  wire pwm_reset = 1'b0;
  wire [7:0] pwm_duty = 8'd0;
  wire pwm_out;
  wire clear = 1'b0;
  pwm pwm_i (
      .clk  (clk),
      .reset(pwm_reset),
      .duty (pwm_duty),
      .out  (pwm_out)
  );
  reg seen = 1'b0;
  always @(posedge clk) seen <= clear ? 1'b0 : seen | pwm_out;
""" + measure("pwm_out", "m"),
        watch=[("m_period", "period"), ("m_highs", "highs"), ("seen", "seen")],
        drive=[("pwm_reset", "reset"), ("pwm_duty", "duty"),
               ("clear", "clear")],
        check=check_pwm))

    # ---- heartbeat: 1 Hz, half high ----
    def check_heartbeat(d, made):
        time.sleep(2.2)
        v = d.read()
        expect("period", v["period"], hz)
        near("high", v["highs"], hz // 2, 1)

    tests.append(Test("heartbeat", "heartbeat", {}, """
  wire heartbeat_reset = 1'b0;
  wire heartbeat_led;
  heartbeat heartbeat_i (
      .clk  (clk),
      .reset(heartbeat_reset),
      .led  (heartbeat_led)
  );
""" + measure("heartbeat_led", "m", bits=28),
        watch=[("m_period", "period"), ("m_highs", "highs")],
        drive=[("heartbeat_reset", "reset")],
        check=check_heartbeat))

    # ---- dds: a 1 kHz sine, 1 to 255 ----
    def check_dds(d, made):
        d.pulse("clear")
        time.sleep(0.03)
        v = d.read()
        period = hz // 1000
        near("period", v["period"], period, 1)
        # 128, the middle, counts as high: one table step (1/256 of the
        # period) over.
        near("half high", v["highs"], period // 2 + period // 256, 2)
        expect("lowest sample", v["lo"], 1)
        expect("highest sample", v["hi"], 255)

    tests.append(Test("dds", "dds", {}, """
  wire dds_reset = 1'b0;
  wire [7:0] dds_sample;
  wire clear = 1'b0;
  dds dds_i (
      .clk   (clk),
      .reset (dds_reset),
      .sample(dds_sample)
  );
  wire above = dds_sample[7];
  // lo is kept inverted, so it starts at 0 like every register.
  reg [7:0] lo_n = 8'd0, hi = 8'd0;
  always @(posedge clk)
    if (clear) begin lo_n <= 8'd0; hi <= 8'd0; end
    else begin
      if (~dds_sample > lo_n) lo_n <= ~dds_sample;
      if (dds_sample > hi) hi <= dds_sample;
    end
  wire [7:0] lo = ~lo_n;
""" + measure("above", "m"),
        watch=[("m_period", "period"), ("m_highs", "highs"), ("lo", "lo"),
               ("hi", "hi")],
        drive=[("dds_reset", "reset"), ("clear", "clear")],
        check=check_dds))

    # ---- the numbers that are ports: changed while the module runs ----
    # The counter's wrap, the clock divider's tick and the DDS's top bit are
    # measured; each has a period that follows its port.
    def check_period(values):
        def check(d, made):
            for value, period, tolerance in values:
                d.set("value", value)
                time.sleep(0.03)
                near(f"period with {value}", d.get("period"), period, tolerance)
        return check

    tests.append(Test("counter_port", "counter",
                      {"modulus_mode": "port", "modulus_bits": 12}, """
  wire [11:0] value = 12'd1000;
  wire [11:0] count;
  wire wrap;
  counter counter_i (
      .clk    (clk),
      .reset  (1'b0),
      .modulus(value),
      .count  (count),
      .wrap   (wrap)
  );
""" + measure("wrap", "m"),
        watch=[("m_period", "period")], drive=[("value", "value")],
        check=check_period([(1000, 1000, 0), (3000, 3000, 0), (7, 7, 0),
                            (4095, 4095, 0), (2, 2, 0)])))

    tests.append(Test("clock_divider_port", "clock_divider",
                      {"divide_by": "number", "divisor_mode": "port"}, """
  wire [15:0] value = 16'd1000;
  wire tick;
  clock_divider clock_divider_i (
      .clk    (clk),
      .reset  (1'b0),
      .divisor(value),
      .tick   (tick)
  );
""" + measure("tick", "m"),
        watch=[("m_period", "period")], drive=[("value", "value")],
        check=check_period([(1000, 1000, 0), (60000, 60000, 0), (3, 3, 0),
                            (2, 2, 0), (0, 2, 0)])))

    def dds_step(frequency):
        return round(frequency * 2**32 / hz)

    tests.append(Test("dds_port", "dds", {"frequency_mode": "port"}, f"""
  wire [31:0] value = 32'd{dds_step(1000)};
""" + """  wire [7:0] sample;
  dds dds_i (
      .clk   (clk),
      .reset (1'b0),
      .step  (value),
      .sample(sample)
  );
  wire above = sample[7];
""" + measure("above", "m"),
        watch=[("m_period", "period")], drive=[("value", "value")],
        check=check_period([(dds_step(f), hz // f, 1)
                            for f in (1000, 440, 5000)])))

    # ---- rotary_encoder: quadrature steps both ways ----
    seq = [(0, 0), (0, 1), (1, 1), (1, 0)]

    def turn(d, pos, steps):
        """Moves the pins `steps` quarter steps from seq[pos]."""
        for _ in range(abs(steps)):
            pos = (pos + (1 if steps > 0 else -1)) % 4
            d.set("a", seq[pos][0])
            d.set("b", seq[pos][1])
            time.sleep(0.002)
        return pos

    def check_rotary(d, made):
        reset(d)
        expect("count after reset", d.get("count"), 0)
        pos = turn(d, 0, 4)
        v = d.read()
        if v["count"] not in (1, 255):
            raise Fail(f"count after one step: {v['count']}")
        sign = 1 if v["count"] == 1 else -1
        up = v["up"]
        expect("steps", v["steps"], 1)
        pos = turn(d, pos, -4)
        v = d.read()
        expect("count after one step back", v["count"], 0)
        expect("up after a step back", v["up"], 1 - up)
        pos = turn(d, pos, 12)
        expect("count after three steps", d.get("count"), (3 * sign) & 0xFF)
        pos = turn(d, pos, 2)
        expect("count after half a step", d.get("count"), (3 * sign) & 0xFF)
        pos = turn(d, pos, -2)
        v = d.read()
        expect("count after half a step back", v["count"], (3 * sign) & 0xFF)
        print(f"      a leading b counts {'up' if sign > 0 else 'down'}; "
              f"{v['steps']} steps")

    tests.append(Test("rotary_encoder", "rotary_encoder", {}, """
  wire re_reset = 1'b0;
  wire re_a = 1'b0;
  wire re_b = 1'b0;
  wire re_step;
  wire re_up;
  wire [7:0] re_count;
  rotary_encoder rotary_encoder_i (
      .clk  (clk),
      .reset(re_reset),
      .a    (re_a),
      .b    (re_b),
      .step (re_step),
      .up   (re_up),
      .count(re_count)
  );
  reg [7:0] steps = 8'd0;
  always @(posedge clk) steps <= re_reset ? 8'd0 : steps + re_step;
""", watch=[("re_count", "count"), ("re_up", "up"), ("steps", "steps")],
        drive=[("re_reset", "reset"), ("re_a", "a"), ("re_b", "b")],
        check=check_rotary))

    # ---- seven_segment: each digit's segments, one digit at a time ----
    font = [0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07,
            0x7F, 0x6F, 0x77, 0x7C, 0x39, 0x5E, 0x79, 0x71]

    def check_seven(d, made):
        value, dots = 0x8E5A, 0b0101
        d.set("value", value)
        d.set("dots", dots)
        time.sleep(0.01)
        seen = set()
        for _ in range(300):
            v = d.read()
            on = (~v["digits"]) & 0xF
            if on not in (1, 2, 4, 8):
                raise Fail(f"digits {v['digits']:04b}: not one digit on")
            k = on.bit_length() - 1
            hexd = (value >> (4 * k)) & 0xF
            want = (~((((dots >> k) & 1) << 7) | font[hexd])) & 0xFF
            expect(f"segments of digit {k} ({hexd:X})", v["segments"], want)
            seen.add(k)
            if len(seen) == 4:
                break
        else:
            raise Fail(f"saw only digits {sorted(seen)}")
        d.set("reset", 1)
        time.sleep(0.005)
        v = d.read()
        expect("digits on reset", v["digits"], 0xF)
        expect("segments on reset", v["segments"], 0xFF)
        d.set("reset", 0)

    tests.append(Test("seven_segment", "seven_segment", {}, """
  wire ss_reset = 1'b0;
  wire [15:0] ss_value = 16'd0;
  wire [3:0] ss_dots = 4'd0;
  wire [7:0] ss_segments;
  wire [3:0] ss_digits;
  seven_segment seven_segment_i (
      .clk     (clk),
      .reset   (ss_reset),
      .value   (ss_value),
      .dots    (ss_dots),
      .segments(ss_segments),
      .digits  (ss_digits)
  );
""", watch=[("ss_segments", "segments"), ("ss_digits", "digits")],
        drive=[("ss_reset", "reset"), ("ss_value", "value"),
               ("ss_dots", "dots")],
        check=check_seven))

    # ---- debounce: a press held, a one-cycle glitch ignored ----
    def check_debounce(d, made):
        time.sleep(0.03)
        expect("pressed at rest", d.get("pressed"), 0)
        d.set("press", 0b0001)
        time.sleep(0.03)
        expect("pressed, button 0 held", d.get("pressed"), 0b0001)
        d.pulse("glitch", 5)
        time.sleep(0.03)
        expect("pressed after glitches", d.get("pressed"), 0b0001)
        # Button 3's press shows after 10 ms, by the host's clock: the
        # USB round trips make it 8 to 20 ms.
        t0 = d.set("press", 0b1001)
        while True:
            v = d.read()
            if v["pressed"] != 0b0001 or v["time_ms"] - t0 > 100:
                break
        expect("pressed, buttons 0 and 3 held", v["pressed"], 0b1001)
        took = v["time_ms"] - t0
        if not 8 <= took <= 20:
            raise Fail(f"button 3's press showed after {took} ms, expected 10")
        print(f"      button 3's press showed after {took} ms")
        d.set("press", 0)
        time.sleep(0.03)
        expect("pressed after release", d.get("pressed"), 0)

    tests.append(Test("debounce", "debounce", {"inputs": 4, "active": "low"}, """
  wire db_reset = 1'b0;
  wire [3:0] db_press = 4'd0;
  wire db_glitch = 1'b0;
  // The buttons are active low: 0 while pressed.
  wire [3:0] debounce_buttons = ~(db_press | {2'b00, db_glitch, 1'b0});
  wire [3:0] db_pressed;
  debounce debounce_i (
      .clk    (clk),
      .reset  (db_reset),
      .buttons(debounce_buttons),
      .pressed(db_pressed)
  );
""", watch=[("db_pressed", "pressed")],
        drive=[("db_reset", "reset"), ("db_press", "press"),
               ("db_glitch", "glitch")],
        check=check_debounce))

    # ---- ws2812: 192 bits a frame, the first LED's 24 in GRB order ----
    def check_ws2812(d, made):
        d.set("color", 0x123456)
        time.sleep(0.02)
        v = d.read()
        expect("bits in a frame", v["frame_bits"], 192)
        expect("first LED's bits (GRB)", v["first"], 0x341256)
        cycles = result(made, "Clock cycles per bit")
        expect("shortest bit", v["bit_min"], cycles)
        expect("longest bit", v["bit_max"], cycles)
        f = v["frames"]
        time.sleep(0.01)
        if d.get("frames") == f:
            raise Fail("no new frames")

    ws_bit = round(hz * 1.25e-6)
    tests.append(Test("ws2812", "ws2812", {}, f"""
  wire ws_reset = 1'b0;
  wire [23:0] ws_color = 24'd0;
  wire [2:0] ws_index;
  wire ws_data;
  ws2812 ws2812_i (
      .clk  (clk),
      .reset(ws_reset),
      .color(ws_color),
      .index(ws_index),
      .data (ws_data)
  );
  reg wprev = 1'b0;
  reg [7:0] hcnt = 8'd0;
  reg [7:0] bcyc = 8'd0;
  reg [11:0] lowcnt = 12'd0;
  reg [7:0] bits = 8'd0, frame_bits = 8'd0, frames = 8'd0;
  reg [23:0] sh = 24'd0, first = 24'd0;
  // bit_min kept inverted, so it starts at 0.
  reg [7:0] bit_min_n = 8'd0, bit_max = 8'd0;
  always @(posedge clk) begin
    wprev <= ws_data;
    bcyc <= bcyc + 8'd1;
    if (ws_data) begin
      hcnt <= hcnt + 8'd1;
      lowcnt <= 12'd0;
    end else if (lowcnt != 12'hfff) begin
      lowcnt <= lowcnt + 12'd1;
    end
    if (ws_data && !wprev) begin
      // A bit starts: the previous bit's length, unless it ended a frame.
      if (lowcnt < 12'd{ws_bit * 2} && bits != 8'd0) begin
        if (~bcyc > bit_min_n) bit_min_n <= ~bcyc;
        if (bcyc > bit_max) bit_max <= bcyc;
      end
      bcyc <= 8'd1;
    end
    if (!ws_data && wprev) begin
      bits <= bits + 8'd1;
      hcnt <= 8'd0;
      sh <= {{sh[22:0], hcnt > 8'd{ws_bit // 2}}};
      if (bits == 8'd23) first <= {{sh[22:0], hcnt > 8'd{ws_bit // 2}}};
    end else if (lowcnt == 12'd{ws_bit * 4} && bits != 8'd0) begin
      frame_bits <= bits;
      bits <= 8'd0;
      frames <= frames + 8'd1;
    end
  end
  wire [7:0] bit_min = ~bit_min_n;
""", watch=[("frame_bits", "frame_bits"), ("first", "first"),
            ("frames", "frames"), ("bit_min", "bit_min"),
            ("bit_max", "bit_max")],
        drive=[("ws_reset", "reset"), ("ws_color", "color")],
        check=check_ws2812))

    # ---- uart: tx looped to rx ----
    def check_uart(d, made):
        reset(d)
        n = 0
        for byte in (0x55, 0x00, 0xFF, 0xA7, 0x41):
            expect("tx_ready", d.get("tx_ready"), 1)
            d.set("tx_data", byte)
            d.pulse("tx_valid")
            n += 1
            time.sleep(0.003)
            v = d.read()
            expect(f"rx_data after {byte:#04x}", v["rx_data"], byte)
            expect("bytes received", v["received"], n)
            expect("errors", v["errors"], 0)
        v = d.read()
        near("bit time", v["bit_cycles"], result(made, "Clock cycles per bit"),
             1)

    tests.append(Test("uart", "uart", {}, """
  wire uart_reset = 1'b0;
  wire [7:0] uart_tx_data = 8'd0;
  wire uart_tx_valid = 1'b0;
  wire uart_tx_ready;
  wire uart_tx;
  wire [7:0] uart_rx_data;
  wire uart_rx_valid;
  wire uart_rx_error;
  uart uart_i (
      .clk     (clk),
      .reset   (uart_reset),
      .tx_data (uart_tx_data),
      .tx_valid(uart_tx_valid),
      .tx_ready(uart_tx_ready),
      .tx      (uart_tx),
      .rx      (uart_tx),
      .rx_data (uart_rx_data),
      .rx_valid(uart_rx_valid),
      .rx_error(uart_rx_error)
  );
  reg [7:0] received = 8'd0, errors = 8'd0;
  always @(posedge clk) begin
    if (uart_reset) begin received <= 8'd0; errors <= 8'd0; end
    else begin
      received <= received + uart_rx_valid;
      errors <= errors + uart_rx_error;
    end
  end
  // The start bit's length: tx falls, then the first rise (0x55's bit 0 is 1).
  reg tprev = 1'b0;
  reg [9:0] low = 10'd0, bit_cycles = 10'd0;
  always @(posedge clk) begin
    tprev <= uart_tx;
    if (!uart_tx) low <= low + 10'd1;
    else begin
      if (!tprev && uart_tx_data == 8'h55) bit_cycles <= low;
      low <= 10'd0;
    end
  end
""", watch=[("uart_rx_data", "rx_data"), ("uart_tx_ready", "tx_ready"),
            ("received", "received"), ("errors", "errors"),
            ("bit_cycles", "bit_cycles")],
        drive=[("uart_reset", "reset"), ("uart_tx_data", "tx_data"),
               ("uart_tx_valid", "tx_valid")],
        check=check_uart))

    # ---- spi: mosi looped to miso ----
    def check_spi(d, made):
        reset(d)
        n = 0
        for byte in (0x5A, 0xC3, 0x00, 0xFF):
            expect("ready", d.get("ready"), 1)
            d.set("tx_data", byte)
            d.pulse("start")
            n += 1
            time.sleep(0.002)
            v = d.read()
            expect(f"rx_data after {byte:#04x}", v["rx_data"], byte)
            expect("transfers", v["received"], n)
            expect("sck rising edges", v["sck_edges"], 8 * n)
            expect("cs_n after the transfer", v["cs_n"], 1)
            expect("cs_n falls", v["cs_falls"], n)

    tests.append(Test("spi", "spi", {}, """
  wire spi_reset = 1'b0;
  wire spi_start = 1'b0;
  wire [7:0] spi_tx_data = 8'd0;
  wire spi_hold = 1'b0;
  wire spi_ready;
  wire [7:0] spi_rx_data;
  wire spi_rx_valid;
  wire spi_sck;
  wire spi_mosi;
  wire spi_cs_n;
  spi spi_i (
      .clk     (clk),
      .reset   (spi_reset),
      .start   (spi_start),
      .tx_data (spi_tx_data),
      .hold    (spi_hold),
      .ready   (spi_ready),
      .rx_data (spi_rx_data),
      .rx_valid(spi_rx_valid),
      .sck     (spi_sck),
      .mosi    (spi_mosi),
      .miso    (spi_mosi),
      .cs_n    (spi_cs_n)
  );
  reg sprev = 1'b0, cprev = 1'b0;
  reg [7:0] received = 8'd0, sck_edges = 8'd0, cs_falls = 8'd0;
  always @(posedge clk) begin
    sprev <= spi_sck;
    cprev <= spi_cs_n;
    if (spi_reset) begin
      received <= 8'd0; sck_edges <= 8'd0; cs_falls <= 8'd0;
    end else begin
      received <= received + spi_rx_valid;
      sck_edges <= sck_edges + (spi_sck && !sprev);
      cs_falls <= cs_falls + (!spi_cs_n && cprev);
    end
  end
""", watch=[("spi_rx_data", "rx_data"), ("spi_ready", "ready"),
            ("received", "received"), ("sck_edges", "sck_edges"),
            ("spi_cs_n", "cs_n"), ("cs_falls", "cs_falls")],
        drive=[("spi_reset", "reset"), ("spi_start", "start"),
               ("spi_tx_data", "tx_data")],
        check=check_spi))

    # ---- i2c: no device on the bus, so every write is NACKed ----
    def check_i2c(d, made):
        reset(d)
        time.sleep(0.002)

        def command(c, data=0, ack=0):
            expect("ready", d.get("ready"), 1)
            n = d.get("dones")
            d.set("command", c)
            d.set("tx_data", data)
            d.set("ack_read", ack)
            d.pulse("go")
            time.sleep(0.003)
            expect(f"done after command {c}", d.get("dones"), (n + 1) & 0xFF)

        command(0)
        command(1, 0xA0)
        expect("acked with no device", d.get("acked"), 0)
        command(2)
        expect("rx_data with no device (pulled up)", d.get("rx_data"), 0xFF)
        command(3)
        v = d.read()
        expect("scl at rest", v["scl_in"], 1)
        expect("sda at rest", v["sda_in"], 1)
        # Write and read: 9 each; start and stop: one or two more.
        if not 19 <= v["scl_edges"] <= 21:
            raise Fail(f"{v['scl_edges']} scl rising edges, expected 19-21")
        print(f"      scl rising edges: {v['scl_edges']}")

    # Two free pins with pull-ups: the first two PMOD pins that no other
    # resource uses (on some boards, such as the iCESugar v1.5, a PMOD
    # also carries the UART, which the debugger needs).
    used = set()
    for r in board["resources"].values():
        if r["type"] == "pmod":
            continue
        for k, v in r.items():
            if k == "pins":
                used.update(v)
            elif isinstance(v, str) and k not in ("type", "io_standard",
                                                  "active"):
                used.add(v)
    free = [pin for r in board["resources"].values() if r["type"] == "pmod"
            for pin in r["pins"] if pin not in used]
    pmod = len(free) >= 2
    i2c_pins = free[:2] if pmod else ["0", "0"]
    tests.append(Test("i2c", "i2c", {}, """
  wire i2c_reset = 1'b0;
  wire i2c_go = 1'b0;
  wire [1:0] i2c_command = 2'd0;
  wire [7:0] i2c_tx_data = 8'd0;
  wire i2c_ack_read = 1'b0;
  wire i2c_ready;
  wire i2c_done;
  wire [7:0] i2c_rx_data;
  wire i2c_acked;
  i2c i2c_i (
      .clk     (clk),
      .reset   (i2c_reset),
      .go      (i2c_go),
      .command (i2c_command),
      .tx_data (i2c_tx_data),
      .ack_read(i2c_ack_read),
      .ready   (i2c_ready),
      .done    (i2c_done),
      .rx_data (i2c_rx_data),
      .acked   (i2c_acked),
      .scl     (scl),
      .sda     (sda)
  );
  reg scl_in = 1'b0, sda_in = 1'b0, scl_prev = 1'b0;
  reg [7:0] dones = 8'd0, scl_edges = 8'd0;
  always @(posedge clk) begin
    scl_in <= scl;
    sda_in <= sda;
    scl_prev <= scl_in;
    dones <= dones + i2c_done;
    scl_edges <= scl_edges + (scl_in && !scl_prev);
  end
""", ports=[("inout scl", [("scl", (i2c_pins[0], "pullup"))]),
            ("inout sda", [("sda", (i2c_pins[1], "pullup"))])],
        skip=None if pmod else "no PMOD for the bus's pins",
        watch=[("i2c_ready", "ready"), ("dones", "dones"),
               ("i2c_acked", "acked"), ("i2c_rx_data", "rx_data"),
               ("scl_in", "scl_in"), ("sda_in", "sda_in"),
               ("scl_edges", "scl_edges")],
        drive=[("i2c_reset", "reset"), ("i2c_go", "go"),
               ("i2c_command", "command"), ("i2c_tx_data", "tx_data"),
               ("i2c_ack_read", "ack_read")],
        check=check_i2c))

    # ---- lcd: no LCD; the nibbles it sends ----
    def check_lcd(d, made):
        d.set("character", 0x41)
        time.sleep(0.2)
        v = d.read()
        if v["e_falls"] < 100:
            raise Fail(f"only {v['e_falls']} E pulses")
        expect("last character sent", v["last_char"], 0x41)
        positions = {d.get("position") for _ in range(50)}
        if len(positions) < 3:
            raise Fail(f"position seen only at {sorted(positions)}")
        d.set("character", 0x7A)
        time.sleep(0.05)
        expect("last character sent", d.get("last_char"), 0x7A)

    tests.append(Test("lcd", "lcd", {}, """
  wire lcd_reset = 1'b0;
  wire [7:0] lcd_character = 8'd0;
  wire [4:0] lcd_position;
  wire lcd_rs;
  wire lcd_e;
  wire [3:0] lcd_d;
  lcd lcd_i (
      .clk      (clk),
      .reset    (lcd_reset),
      .character(lcd_character),
      .position (lcd_position),
      .rs       (lcd_rs),
      .e        (lcd_e),
      .d        (lcd_d)
  );
  // The LCD reads rs and d as E falls: high nibble, then low.
  reg eprev = 1'b0, half = 1'b0;
  reg [3:0] hi = 4'd0;
  reg [7:0] last_char = 8'd0;
  reg [15:0] e_falls = 16'd0;
  always @(posedge clk) begin
    eprev <= lcd_e;
    if (eprev && !lcd_e) begin
      if (e_falls != 16'hffff) e_falls <= e_falls + 16'd1;
      if (lcd_rs) begin
        if (!half) hi <= lcd_d;
        else last_char <= {hi, lcd_d};
        half <= !half;
      end else half <= 1'b0;
    end
  end
""", watch=[("lcd_position", "position"), ("e_falls", "e_falls"),
            ("last_char", "last_char")],
        drive=[("lcd_reset", "reset"), ("lcd_character", "character")],
        check=check_lcd))

    # ---- spi_flash: read the bitstream's start from the board's flash ----
    def check_spi_flash(d, made):
        time.sleep(0.2)
        expect("ready", d.get("ready"), 1)
        first = []
        for a in range(8):
            d.set("address", a)
            d.set("length", 1)
            d.pulse("start")
            time.sleep(0.002)
            first.append(d.get("rd_data"))
        shown = " ".join(f"{b:02X}" for b in first)
        d.set("address", 0)
        d.set("length", 256)
        d.pulse("start")
        time.sleep(0.01)
        v = d.read()
        expect("bytes read", v["count"], 256)
        expect("ready after reading", v["ready"], 1)
        if not v["found_at"]:
            raise Fail(f"no {sync_text} (the bitstream's sync word) in the "
                       f"flash's first 256 bytes; bytes 0-7: {shown}; "
                       f"cycles cs low {v['cs_low']}, miso low {v['miso_low']}")
        print(f"      bytes 0-7: {shown}; sync word ends at byte "
              f"{v['found_at'] - 1}")

    # The bitstream's sync word, which every bitstream has near its start.
    sync = {"ice40": 0x7EAA997E, "ecp5": 0xFFFFBDB3,
            "artix7": 0xAA995566, "spartan7": 0xAA995566,
            "zynq7000": 0xAA995566}.get(board["family"], 0)
    sync_text = " ".join(f"{(sync >> s) & 0xFF:02X}" for s in (24, 16, 8, 0))
    flash = resource(board, "spi_flash") or {}
    sck = "clk" in flash  # else the module drives the FPGA's own clock pin
    flash_ports = [(d, n, flash.get(k, "0")) for d, n, k in (
        ("output", "flash_cs", "cs"), ("output", "flash_clk", "clk"),
        ("output", "flash_mosi", "mosi"), ("input", "flash_miso", "miso"),
        ("output", "flash_wp", "wp"), ("output", "flash_hold", "hold"))
        if k != "clk" or sck]
    tests.append(Test("spi_flash", "spi_flash", {}, """
  wire sf_reset = 1'b0;
  wire sf_start = 1'b0;
  wire [23:0] sf_address = 24'd0;
  wire [23:0] sf_length = 24'd0;
  wire sf_wr_taken;
  wire sf_ready;
  wire [7:0] sf_rd_data;
  wire sf_rd_valid;
  spi_flash spi_flash_i (
      .clk     (clk),
      .reset   (sf_reset),
      .start   (sf_start),
      .op      (2'd0),
      .address (sf_address),
      .length  (sf_length),
      .wr_data (8'd0),
      .wr_taken(sf_wr_taken),
      .ready   (sf_ready),
      .rd_data (sf_rd_data),
      .rd_valid(sf_rd_valid),
      .cs_n    (flash_cs),
SCK      .mosi    (flash_mosi),
      .miso    (flash_miso),
      .wp_n    (flash_wp),
      .hold_n  (flash_hold)
  );
  reg [8:0] count = 9'd0;
  reg [8:0] found_at = 9'd0;
  reg [31:0] last4 = 32'd0;
  // Diagnostics, for a failure: cycles with cs_n low, and with miso low
  // among them (miso stays high when the flash doesn't answer).
  reg [23:0] cs_low = 24'd0, miso_low = 24'd0;
  always @(posedge clk) begin
    if (!flash_cs) cs_low <= cs_low + 24'd1;
    if (!flash_cs && !flash_miso) miso_low <= miso_low + 24'd1;
  end
  always @(posedge clk) begin
    if (sf_start) begin count <= 9'd0; found_at <= 9'd0; end
    else if (sf_rd_valid) begin
      count <= count + 9'd1;
      last4 <= {last4[23:0], sf_rd_data};
      if ({last4[23:0], sf_rd_data} == SYNC && found_at == 9'd0)
        found_at <= count + 9'd1;
    end
  end
""".replace("SCK", "      .sck     (flash_clk),\n" if sck else "")
        .replace("SYNC", f"32'h{sync:08X}"),
        ports=[(f"{d} {n}", [(n, pin)]) for d, n, pin in flash_ports],
        skip=None if flash and sync else "no SPI flash, or no sync word "
        "known for the family",
        watch=[("sf_ready", "ready"), ("count", "count"),
               ("found_at", "found_at"), ("sf_rd_data", "rd_data"),
               ("cs_low", "cs_low"), ("miso_low", "miso_low")],
        drive=[("sf_reset", "reset"), ("sf_start", "start"),
               ("sf_address", "address"), ("sf_length", "length")],
        check=check_spi_flash))

    # ---- sd_card: read, write and read back a block of a real card ----
    # A card must be in the slot. It writes one block and then puts back what
    # was in it, but a test that stops halfway may leave it changed.
    def check_sd_card(d, made):
        end = time.time() + 5
        while not d.get("ready"):
            if time.time() > end:
                raise Fail("no card, or it doesn't start")
            time.sleep(0.1)

        def run(what, op, block):
            """Reads (op read_card) or writes a block; returns its values."""
            d.set("block", block)
            d.pulse(op)
            time.sleep(0.3)
            v = d.read()
            expect(f"{what}: busy", v["busy"], 0)
            expect(f"{what}: error", v["error"], 0)
            expect(f"{what}: bytes", v["count"], 512)
            return v

        us = 1e6 / hz
        v = run("reading block 0", "read_card", 0)
        print(f"      block 0 ends with {v['last2']:04X}; started in "
              f"{v['start_cycles'] * us / 1000:.1f} ms; read in "
              f"{v['cycles'] * us:.0f} us")
        crc = v["sum"]
        for i in range(20):
            v = run(f"reading block 0 again, {i}", "read_card", 0)
            expect("the same bytes", v["sum"], crc)

        # Block 200,000 is 100 MB into the card.
        block = 200_000
        d.set("save", 1)
        old = run("reading the block to write", "read_card", block)["sum"]
        d.set("save", 0)
        slowest = 0
        try:
            for seed in (0x00, 0xFF, 0x5A):
                d.set("seed", seed)
                v = run(f"writing pattern {seed:02X}", "write_card", block)
                slowest = max(slowest, v["cycles"])
                v = run(f"reading pattern {seed:02X}", "read_card", block)
                expect(f"wrong bytes of pattern {seed:02X}", v["wrong"], 0)
        finally:
            d.set("restore", 1)
            run("putting the block back", "write_card", block)
        v = run("reading it", "read_card", block)
        expect("the block as it was", v["sum"], old)
        print(f"      slowest write {slowest * us / 1000:.1f} ms")

        # A block past the card's end is an error, and the card starts again.
        d.set("block", 0xFFFFFFFF)
        d.pulse("read_card")
        time.sleep(2)
        v = d.read()
        expect("past the end: error", v["error"], 1)
        expect("past the end: ready again", v["ready"], 1)
        v = run("reading after an error", "read_card", 0)
        expect("the same bytes after an error", v["sum"], crc)

    card = resource(board, "sd_card") or {}
    tests.append(Test("sd_card", "sd_card",
                      {"access": "read_write", "clock_mhz": board["mhz"]}, """
  wire sd_read = 1'b0;
  wire sd_write = 1'b0;
  wire sd_save = 1'b0;     // 1: a read keeps its bytes in mem.
  wire sd_restore = 1'b0;  // 1: a write takes its bytes from mem.
  wire [31:0] sd_block = 32'd0;
  wire [7:0] sd_seed = 8'd0;
  wire [7:0] rd_data;
  wire rd_valid, wr_taken, sd_ready, sd_busy, sd_error;
  reg [9:0] count = 10'd0;
  reg [9:0] wrong = 10'd0;
  reg [15:0] last2 = 16'd0;
  reg [31:0] sum = 32'd0;
  reg [31:0] cycles = 32'd0;
  reg [31:0] start_cycles = 32'd0;
  reg started = 1'b0;
  reg [7:0] mem[0:511];
  reg [7:0] kept = 8'd0;
  wire [7:0] pattern = count[7:0] ^ {7'd0, count[8]} ^ sd_seed;
  always @(posedge clk) begin
    if (rd_valid && sd_save) mem[count[8:0]] <= rd_data;
    kept <= mem[count[8:0]];
  end
  sd_card sd_card_i (
      .clk     (clk),
      .reset   (1'b0),
      .read    (sd_read),
      .write   (sd_write),
      .block   (sd_block),
      .rd_data (rd_data),
      .rd_valid(rd_valid),
      .wr_data (sd_restore ? kept : pattern),
      .wr_taken(wr_taken),
      .ready   (sd_ready),
      .busy    (sd_busy),
      .error   (sd_error),
      .cs_n    (sd_dat3),
      .sck     (sd_clk),
      .mosi    (sd_cmd),
      .miso    (sd_dat0)
  );
  always @(posedge clk) begin
    if (sd_ready) started <= 1'b1;
    if (!started && !sd_ready) start_cycles <= start_cycles + 32'd1;
    if (sd_busy) cycles <= cycles + 32'd1;
    if ((sd_read || sd_write) && sd_ready) begin
      count <= 10'd0;
      wrong <= 10'd0;
      sum <= 32'd0;
      cycles <= 32'd0;
    end else if (rd_valid || wr_taken) begin
      count <= count + 10'd1;
      if (rd_valid) begin
        last2 <= {last2[7:0], rd_data};
        sum <= {sum[30:0], sum[31]} + {24'd0, rd_data};
        if (rd_data != pattern) wrong <= wrong + 10'd1;
      end
    end
  end
""" + "".join(f"  assign {r['name']} = 1'b{int(r['level'] == 'high')};\n"
              for r in card.get("requires", []) if r["type"] == "drive"),
        ports=[(f"{d} sd_{n}", [(f"sd_{n}", card.get(n, "0"))])
               for d, n in (("output", "clk"), ("output", "cmd"),
                            ("input", "dat0"), ("output", "dat3"))]
        + [(f"output {r['name']}", [(r["name"], r["pins"][0])])
           for r in card.get("requires", []) if r["type"] == "drive"],
        skip=None if card else "no SD card slot",
        watch=[("sd_ready", "ready"), ("sd_busy", "busy"),
               ("sd_error", "error"), ("count", "count"), ("wrong", "wrong"),
               ("last2", "last2"), ("sum", "sum"), ("cycles", "cycles"),
               ("start_cycles", "start_cycles")],
        drive=[("sd_read", "read_card"), ("sd_write", "write_card"),
               ("sd_save", "save"), ("sd_restore", "restore"),
               ("sd_block", "block"), ("sd_seed", "seed")],
        check=check_sd_card))

    # ---- rgb_led: builds with SB_RGBA_DRV; colors set, nothing to read ----
    def check_rgb(d, made):
        for r, g, b in ((255, 0, 0), (0, 255, 0), (0, 0, 255), (0, 0, 0)):
            d.set("red", r)
            d.set("green", g)
            d.set("blue", b)
            time.sleep(0.2)
        expect("reset read back", d.get("reset_seen"), 0)

    rgb = resource(board, "rgb_led") or {}
    tests.append(Test("rgb_led", "rgb_led", {}, """
  wire rgb_reset = 1'b0;
  wire [7:0] rgb_red = 8'd0;
  wire [7:0] rgb_green = 8'd0;
  wire [7:0] rgb_blue = 8'd0;
  rgb_led_driver rgb_led_driver_i (
      .clk  (clk),
      .reset(rgb_reset),
      .red  (rgb_red),
      .green(rgb_green),
      .blue (rgb_blue),
      .led  (rgb_led)
  );
  reg reset_seen = 1'b0;
  always @(posedge clk) reset_seen <= rgb_reset;
""", ports=[("output [2:0] rgb_led",
                 [(f"rgb_led[{i}]", rgb.get(c, "0"))
                  for i, c in enumerate(("red", "green", "blue"))])],
        skip=None if rgb else "no RGB LED",
        watch=[("reset_seen", "reset_seen")],
        drive=[("rgb_reset", "reset"), ("rgb_red", "red"),
               ("rgb_green", "green"), ("rgb_blue", "blue")],
        check=check_rgb))

    return tests
