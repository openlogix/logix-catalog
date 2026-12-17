#!/usr/bin/env python3
"""Tests Logix Catalog's Wizards on a real board, through Logix Engine.

For each Wizard: makes its module with run_wizard, wraps it in a small test
design with a debug file, makes a debug build, programs the board, then drives
and reads the module's nets with the debugger and checks what they do. A few
tests (such as pll_normal) make a normal build instead, whose design reports
over the board's UART, which the test reads.

Run by hand, with a board plugged in (CI has no board): the iCESugar v1.5
unless --board names another. The tests take their pins and clock from the
board's resources, and skip a Wizard the board can't use or a test whose
pins the board doesn't list. It reaches the catalog through Logix Engine, like any client:
to test this clone, set LOGIX_DEV_CATALOG_FOLDER to it. It needs Logix
Engine's sample client, logix_engine.py (Logix Engine's docs/scripts), next
to this file or given with --client. docs/wizards.md, Hardware tests, says
how to run it.
"""

import argparse
import importlib.util
import os
import re
import shutil
import sys
import time
import traceback

# The board tested unless --board names another.
BOARD = "icesugar-1-5"


class Skip(Exception):
    pass


class Fail(Exception):
    pass


class EngineError(Exception):
    """Logix Engine's errors: the client's class, set in main."""


def expect(what, got, want):
    if got != want:
        raise Fail(f"{what}: got {got}, expected {want}")


class Debug:
    """Drives and reads the test design through a debug session."""

    def __init__(self, engine, session):
        self.engine = engine
        self.session = session

    def read(self):
        snap = self.engine.call("read_debug", session=self.session)
        values = {v["name"]: int(v["hex"], 16) for v in snap["values"]}
        values["time_ms"] = snap["time_ms"]
        return values

    def get(self, name):
        return self.read()[name]

    def set(self, name, value):
        """Writes a driven net; returns time_ms when it was written."""
        r = self.engine.call("write_debug", session=self.session, name=name,
                             value=int(value))
        return r["time_ms"]

    def release(self, name):
        self.engine.call("write_debug", session=self.session, name=name,
                         release=True)

    def pulse(self, name, times=1):
        for _ in range(times):
            self.engine.call("write_debug", session=self.session, name=name,
                             pulse=True)

    def time_ms(self):
        return self.engine.call("read_debug", session=self.session)["time_ms"]


class Serial:
    """Reads the lines a normal build's design sends over the board's UART."""

    def __init__(self, engine, session):
        self.engine = engine
        self.session = session

    def lines(self, seconds):
        """The complete lines that arrive within `seconds`, as (time, text):
        the last line of each read, timed when the read returned (a read
        returns at the first line ending), so a line's time is within a few
        milliseconds of its arrival."""
        out, buf = [], b""
        first = True
        end = time.time() + seconds
        while time.time() < end:
            r = self.engine.call("read_serial", session=self.session,
                                 wait_ms=200, until="0d0a")
            t = time.time()
            buf += bytes.fromhex(r["hex"])
            *done, buf = buf.split(b"\r\n")
            if first and done:
                done = done[1:]  # The first may have begun before the read.
                first = False
            if done:
                out.append((t, done[-1].decode("ascii", "replace")))
        return out


class Test:
    """One Wizard's test.

    wizard, params: run_wizard's request.
    body: the test design's Verilog, inside module main.
    ports: extra top-level ports, as (declaration, [(name, pin)]); a pin
      is a board pin, or (pin, "pullup").
    watch, drive: (net, name) pairs, net as a path from main.
    check: a function (Debug, run_wizard's result) that raises Fail.
    debug_clock: (net, MHz), or a function of run_wizard's result giving
      it, to run the debugger on an internal clock; else on clk.
    skip: why the board can't run the test, or None.
    normal: a normal build, with no debugger: check gets a Serial for
      the board's UART in place of a Debug. body may then be a function
      of run_wizard's result giving the Verilog.
    """

    def __init__(self, name, wizard, params, body, watch, drive, check,
                 ports=(), extra_files=None, debug_clock=None, skip=None,
                 normal=False):
        self.name = name
        self.wizard = wizard
        self.params = params
        self.body = body
        self.watch = watch
        self.drive = drive
        self.check = check
        self.ports = ports
        self.extra_files = extra_files or {}
        self.debug_clock = debug_clock
        self.skip = skip
        self.normal = normal


def constraints(board, ports):
    """The pin file's text, in the board's family's format: ports are
    (name, pin), pin as in Test.ports."""
    ext = board["constraint_extension"]
    out = []
    for n, pin in ports:
        pull = isinstance(pin, tuple)
        if pull:
            pin = pin[0]
        std = board["io_standards"].get(pin, "LVCMOS33")
        if ext == "pcf":
            out.append(f"set_io {'-pullup yes ' if pull else ''}{n} {pin}")
        elif ext == "lpf":
            out.append(f'LOCATE COMP "{n}" SITE "{pin}";')
            out.append(f'IOBUF PORT "{n}" IO_TYPE={std}'
                       f'{" PULLMODE=UP" if pull else ""};')
        elif ext == "cst":
            out.append(f'IO_LOC "{n}" {pin};')
            out.append(f'IO_PORT "{n}" IO_TYPE={std}'
                       f'{" PULL_MODE=UP" if pull else ""};')
        elif ext == "xdc":
            # PULLTYPE PULLUP, not Vivado's other form, PULLUP true, which
            # nextpnr-xilinx ignores without a word (openXC7 2026-12-14).
            out.append(f"set_property -dict {{PACKAGE_PIN {pin} IOSTANDARD "
                       f"{std}{' PULLTYPE PULLUP' if pull else ''}}} "
                       f"[get_ports {{{n}}}]")
        else:
            raise Skip(f"no {ext} pin files in this test")
    mhz = board["mhz"]
    if ext == "lpf":
        out.append(f'FREQUENCY PORT "clk" {mhz} MHZ;')
    elif ext == "xdc":
        out.append(f"create_clock -period {1000 / mhz:.3f} "
                   "[get_ports {clk}]")
    return "\n".join(out) + "\n"


def write_design(folder, test, made, board):
    os.makedirs(folder, exist_ok=True)
    files = {}
    files[made["file"]] = made["text"]
    for name, text in test.extra_files.items():
        files[name] = text
    decls = ["input clk"] + [d for d, _ in test.ports]
    body = test.body(made) if callable(test.body) else test.body
    files["main.v"] = (
        "module main (\n  " + ",\n  ".join(decls) + "\n);\n"
        + body + "\nendmodule\n")
    ports = [("clk", board["clock_pin"])]
    for _, pins in test.ports:
        ports += pins
    files[board["pin_file"]] = constraints(board, ports)
    if not test.normal:
        files["debug.toml"] = debug_file(test, made)
    for name, text in files.items():
        with open(os.path.join(folder, name), "w") as f:
            f.write(text)
    return sorted(n for n in files if n.endswith((".v", ".sv")))


def debug_file(test, made):
    clock = test.debug_clock
    if callable(clock):
        clock = clock(made)
    if clock:
        net, mhz = clock
        toml = [f'clock = "main.{net}"', f"clock_mhz = {mhz}"]
    else:
        toml = ['clock = "clk"']
    toml.append('uplink = { kind = "uart", resource = "uart" }')
    for net, name in test.watch:
        toml += ["", "[[watch]]", f'net = "main.{net}"', f'name = "{name}"']
    for net, name in test.drive:
        toml += ["", "[[drive]]", f'net = "main.{net}"', f'name = "{name}"']
    return "\n".join(toml) + "\n"


def pick_device(found, board):
    """The one device that is the board under test: a strong match, or,
    for a board whose USB chip is a generic one (such as the Tang Nano
    9K's FTDI), a possible match that the engine says is likely it."""
    devices = found["devices"]
    strong = [d for d in devices if d.get("build_match") == "strong"]
    if len(strong) == 1:
        return strong[0]
    likely = [d for d in devices if d.get("build_match") == "possible"
              and board in d.get("likely_boards", [])]
    if not strong and len(likely) == 1:
        return likely[0]
    raise Fail("no single board found: " + found["status"]["message"])


def run_test(engine, test, board, work):
    made = engine.call("run_wizard", wizard=test.wizard, board=board["id"],
                       parameters=test.params)
    folder = os.path.join(work, test.name)
    shutil.rmtree(folder, ignore_errors=True)
    sources = write_design(folder, test, made, board)
    build_folder = os.path.join(folder, "_build")
    extra = {} if test.normal else {"debug_file": "debug.toml"}
    if board.get("memory"):
        extra["board_variant"] = {"memory": board["memory"]}
    engine.call("build", board=board["id"], top_module="main",
                source_folder=folder, source_files=sources,
                constraint_file=board["pin_file"], build_folder=build_folder,
                **extra)
    found = pick_device(engine.call("list_devices", build_folder=build_folder),
                        board["id"])
    device = found["id"]
    if test.normal:
        if "serial_port" not in found:
            raise Fail("the board's UART port isn't known")
        # Programmed first, as for the debugger: on the Tang Nano 9K, whose
        # BL702 has the programmer and the UART on one chip, a UART port
        # held open while openFPGALoader programs the board stopped giving
        # data until the board was unplugged (macOS, 2026-12-16).
        engine.call("program_board", build_folder=build_folder, device=device)
        if board["toolchain"] == "openxc7":
            # Booting from flash takes 6 to 7 s (open_debug, below).
            time.sleep(8)
        session = engine.call("open_serial", port=found["serial_port"],
                              device=device)["session"]
        try:
            test.check(Serial(engine, session), made)
        finally:
            engine.call("close_serial", session=session)
        return
    engine.call("program_board", build_folder=build_folder, device=device)
    session = open_debug(engine, build_folder, device, board)
    try:
        test.check(Debug(engine, session), made)
    finally:
        engine.call("close_debug", session=session)


def open_debug(engine, build_folder, device, board):
    """Opens the debugger on the board just programmed. An openXC7 board
    programmed in its flash starts the design 6 to 7 s later (the Arty
    A7-35T, openXC7 2026-12-14), since openXC7's bitstreams load at the
    slowest configuration clock, 1 bit at a time; so on openXC7 boards it
    tries again for up to 15 s (and a normal build's test waits 8 s before
    reading the UART). Remove both once openXC7 can set the configuration
    rate and SPI bus width."""
    deadline = time.monotonic() + (15 if board["toolchain"] == "openxc7"
                                   else 0)
    while True:
        try:
            return engine.call("open_debug", build_folder=build_folder,
                               device=device)["session"]
        except Exception:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.5)


# ---- The tests -------------------------------------------------------------


def check_counter(d, made):
    d.set("reset", 1)
    d.pulse("enable")
    d.set("reset", 0)
    expect("after reset", d.get("count"), 0)
    for i in range(1, 6):
        d.pulse("enable")
        expect(f"after {i} steps", d.get("count"), i)
    d.pulse("enable", 4)
    expect("after 9 steps", d.get("count"), 9)
    # Up to 255, then it wraps to 0.
    d.set("reset", 1)
    d.pulse("enable")
    d.set("reset", 0)
    d.pulse("enable", 255)
    expect("after 255 steps", d.get("count"), 255)
    d.pulse("enable")
    expect("after 256 steps (wrapped)", d.get("count"), 0)


COUNTER_BODY = """
  wire counter_reset = 1'b0;
  wire counter_enable = 1'b0;
  wire [7:0] counter_count;
  wire counter_wrap;
  counter counter_i (
      .clk   (clk),
      .reset (counter_reset),
      .enable(counter_enable),
      .count (counter_count),
      .wrap  (counter_wrap)
  );
"""

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hardware_tests import more_tests  # noqa: E402

TESTS = [
    Test("counter", "counter", {"enable": True}, COUNTER_BODY,
         watch=[("counter_count", "count"), ("counter_wrap", "wrap")],
         drive=[("counter_reset", "reset"), ("counter_enable", "enable")],
         check=check_counter),
] 


def all_tests(board):
    return TESTS + more_tests(Test, Fail, Skip, expect, board)


def read_board(engine, board_id):
    """The board's facts the tests use, from get_catalog."""
    cat = engine.call("get_catalog", boards={"fetch": True, "ids": [board_id]},
                      fpgas={"fetch": True}, families={"fetch": True})
    if board_id not in cat["boards"]:
        raise SystemExit(f"no board {board_id} in the catalog")
    b = cat["boards"][board_id]
    res = b.get("resources", {})
    family = cat["fpgas"][b["fpga_id"]]["family"]
    ext = cat["families"][family]["constraint_extension"]
    clock = next(r for r in res.values() if r["type"] == "clock")
    stds = {}
    for r in res.values():
        if "io_standard" not in r:
            continue
        for k, v in r.items():
            if isinstance(v, str) and k not in ("type", "io_standard",
                                                "active"):
                stds[v] = r["io_standard"]
            elif k == "pins":
                for pin in v:
                    stds[pin] = r["io_standard"]
    return {"id": board_id, "family": family,
            "toolchain": cat["families"][family]["toolchain"],
            "constraint_extension": ext,
            "pin_file": "pins." + ext, "clock_pin": clock["pin"],
            "mhz": clock["mhz"], "resources": res, "io_standards": stds}


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("--engine", required=True,
                   help="the logix-engine program")
    p.add_argument("--engine-folder", required=True,
                   help="an engine folder of the test's own")
    p.add_argument("--work", required=True,
                   help="a folder for the test designs and their builds")
    p.add_argument("--client", default=os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "logix_engine.py"),
        help="Logix Engine's sample client (default: next to this file)")
    p.add_argument("--board", default=BOARD,
                   help=f"the board's catalog ID (default: {BOARD})")
    p.add_argument("--memory", choices=["flash", "ram"],
                   help="the board variant's memory (default: its first "
                   "variant's)")
    p.add_argument("only", nargs="*", help="tests to run (default: all)")
    a = p.parse_args()
    if not os.path.isfile(a.client):
        p.error(f"no {a.client}: copy logix_engine.py from Logix Engine's "
                "docs/scripts, or give its path with --client")
    spec = importlib.util.spec_from_file_location("logix_engine", a.client)
    client = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(client)
    global EngineError
    EngineError = client.EngineError
    results = []
    with client.Engine(a.engine, a.engine_folder, []) as engine:
        board = read_board(engine, a.board)
        board["memory"] = a.memory
        tests = all_tests(board)
        unknown = sorted(set(a.only) - {t.name for t in tests})
        if unknown:
            p.error("no such test: " + ", ".join(unknown))
        found = engine.call("get_wizards", board=a.board)["wizards"]
        unusable = {w["id"]: w.get("reason", "") for w in found
                    if not w.get("available", True)}
        print(f"Board: {a.board} ({board['family']}, {board['mhz']} MHz)")
        for t in tests:
            if a.only and t.name not in a.only:
                continue
            start = time.time()
            try:
                if t.wizard in unusable:
                    raise Skip(unusable[t.wizard])
                if t.skip:
                    raise Skip(t.skip)
                run_test(engine, t, board, a.work)
                status, why = "PASS", ""
            except Skip as e:
                status, why = "SKIP", str(e)
            except Fail as e:
                status, why = "FAIL", str(e)
            except EngineError as e:
                status, why = "ERROR", f"{e} ({getattr(e, 'category', '')})"
            except Exception as e:
                status, why = "ERROR", "".join(
                    traceback.format_exception_only(e)).strip()
            secs = time.time() - start
            print(f"{status:5} {t.name:16} {secs:5.0f} s  {why}", flush=True)
            results.append(status)
    failed = sum(s not in ("PASS", "SKIP") for s in results)
    skipped = results.count("SKIP")
    print(f"\n{results.count('PASS')} of {len(results) - skipped} passed"
          + (f", {skipped} skipped." if skipped else "."))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
