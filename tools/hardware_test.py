#!/usr/bin/env python3
"""Tests Logix Catalog's Wizards on a real board, through Logix Engine.

For each Wizard: makes its module with run_wizard, wraps it in a small test
design with a debug file, makes a debug build, programs the board, then drives
and reads the module's nets with the debugger and checks what they do.

Run by hand, with an iCESugar v1.5 plugged in (CI has no board); the tests
use its pins. It reaches the catalog through Logix Engine, like any client:
to test this clone, set LOGIX_DEV_CATALOG_FOLDER to it. It needs Logix
Engine's sample client, logix_engine.py (Logix Engine's docs/scripts), next
to this file or given with --client. docs/wizards.md, Hardware tests, says
how to run it.
"""

import argparse
import importlib.util
import os
import shutil
import sys
import time
import traceback

# The board the tests are written for: its pins are in the tests.
BOARD = "icesugar-1-5"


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


class Test:
    """One Wizard's test.

    wizard, params: run_wizard's request.
    body: the test design's Verilog, inside module main.
    ports: extra top-level ports, as (declaration, [(name, pin)]).
    watch, drive: (net, name) pairs, net as a path from main.
    check: a function (Debug, run_wizard's result) that raises Fail.
    """

    def __init__(self, name, wizard, params, body, watch, drive, check,
                 ports=(), extra_files=None, debug_clock=None):
        self.name = name
        self.wizard = wizard
        self.params = params
        self.body = body
        self.watch = watch
        self.drive = drive
        self.check = check
        self.ports = ports
        self.extra_files = extra_files or {}
        # (net, MHz) to run the debugger on an internal clock; else clk.
        self.debug_clock = debug_clock


def write_design(folder, test, made, board):
    os.makedirs(folder, exist_ok=True)
    files = {}
    files[made["file"]] = made["text"]
    for name, text in test.extra_files.items():
        files[name] = text
    decls = ["input clk"] + [d for d, _ in test.ports]
    files["main.v"] = (
        "module main (\n  " + ",\n  ".join(decls) + "\n);\n"
        + test.body + "\nendmodule\n")
    pcf = [f"set_io clk {board['clock_pin']}"]
    for _, pins in test.ports:
        for n, pin in pins:
            if isinstance(pin, tuple):
                pcf.append(f"set_io {pin[1]} {n} {pin[0]}")
            else:
                pcf.append(f"set_io {n} {pin}")
    files["pins.pcf"] = "\n".join(pcf) + "\n"
    if test.debug_clock:
        net, mhz = test.debug_clock
        toml = [f'clock = "main.{net}"', f"clock_mhz = {mhz}"]
    else:
        toml = ['clock = "clk"']
    toml.append('uplink = { kind = "uart", resource = "uart" }')
    for net, name in test.watch:
        toml += ["", "[[watch]]", f'net = "main.{net}"', f'name = "{name}"']
    for net, name in test.drive:
        toml += ["", "[[drive]]", f'net = "main.{net}"', f'name = "{name}"']
    files["debug.toml"] = "\n".join(toml) + "\n"
    for name, text in files.items():
        with open(os.path.join(folder, name), "w") as f:
            f.write(text)
    return sorted(n for n in files if n.endswith((".v", ".sv")))


def pick_device(found):
    strong = [d for d in found["devices"] if d.get("build_match") == "strong"]
    if len(strong) == 1:
        return strong[0]["id"]
    raise Fail("no single board found: " + found["status"]["message"])


def run_test(engine, test, board, work):
    made = engine.call("run_wizard", wizard=test.wizard, board=board["id"],
                       parameters=test.params)
    folder = os.path.join(work, test.name)
    shutil.rmtree(folder, ignore_errors=True)
    sources = write_design(folder, test, made, board)
    build_folder = os.path.join(folder, "_build")
    engine.call("build", board=board["id"], top_module="main",
                source_folder=folder, source_files=sources,
                constraint_file="pins.pcf", build_folder=build_folder,
                debug_file="debug.toml")
    device = pick_device(engine.call("list_devices", build_folder=build_folder))
    engine.call("program_board", build_folder=build_folder, device=device)
    session = engine.call("open_debug", build_folder=build_folder,
                          device=device)["session"]
    try:
        test.check(Debug(engine, session), made)
    finally:
        engine.call("close_debug", session=session)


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
] + more_tests(Test, Fail, expect)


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
    p.add_argument("only", nargs="*", help="tests to run (default: all)")
    a = p.parse_args()
    unknown = sorted(set(a.only) - {t.name for t in TESTS})
    if unknown:
        p.error("no such test: " + ", ".join(unknown))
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
        cat = engine.call("get_catalog",
                          boards={"fetch": True, "ids": [BOARD]})
        res = cat["boards"][BOARD]["resources"]
        clock = next(r for r in res.values() if r["type"] == "clock")
        board = {"id": BOARD, "clock_pin": clock["pin"], "resources": res}
        for t in TESTS:
            if a.only and t.name not in a.only:
                continue
            start = time.time()
            try:
                run_test(engine, t, board, a.work)
                status, why = "PASS", ""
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
    failed = sum(s != "PASS" for s in results)
    print(f"\n{len(results) - failed} of {len(results)} passed.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
