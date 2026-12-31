"""Tests for tools/check.py: the formatter, and each rule with a board that
breaks it."""

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import check  # noqa: E402

FPGAS, FPGA_PROBLEMS = check.load_fpgas()
GOOD = {
    "$schema": check.BOARD_SCHEMA,
    "name": "Test board",
    "fpga_id": "ice40up5k-sg48",
    "variants": [
        {
            "selector": {"connection": "usb", "memory": "flash"},
            "programmer": "iceprog",
            "args": "-d d:${BUS}/${DEV} ${BITSTREAM}",
            "usb": {"vid": "0403", "pid": "6014"},
            "tested": True,
        }
    ],
    "resources": {
        "clk": {"type": "clock", "pin": "35", "mhz": 12},
        "led": {"type": "leds", "pins": ["37"], "active": "low"},
    },
}
BOARD = check.schema()


def problems(board):
    """Schema errors as (path, message), else the checker's own problems."""
    errors = [("/".join(map(str, e.absolute_path)), e.message) for e in BOARD.iter_errors(board)]
    return errors or check.board_problems(board, FPGAS)


class Catalog(unittest.TestCase):
    def test_the_catalog_is_fine(self):
        self.assertEqual(check.check(), [])

    def test_a_good_board(self):
        self.assertEqual(problems(GOOD), [])

    def test_schema_errors(self):
        for change in [
            lambda b: b.pop("name"),
            lambda b: b.update(extra=1),
            lambda b: b["resources"].update({"2clk": {"type": "clock", "pin": "1", "mhz": 1}}),
            lambda b: b["resources"]["clk"].update(mhz=0),
            lambda b: b["resources"]["clk"].pop("pin"),
            lambda b: b["resources"]["led"].update(type="lamp"),
            lambda b: b["resources"]["led"].update(active="on"),
            lambda b: b["resources"].update(p={"type": "pmod", "pins": ["1", "2"]}),
            lambda b: b["variants"][0].update(programmer="apio"),
            lambda b: b["variants"][0]["usb"].update(vid="403"),
        ]:
            b = copy.deepcopy(GOOD)
            change(b)
            self.assertTrue(problems(b), b)

    def test_rules_beyond_the_schema(self):
        b = copy.deepcopy(GOOD)
        b["fpga_id"] = "no-such-fpga"
        self.assertIn(("fpga_id", "'no-such-fpga' isn't in fpgas/."), problems(b))
        b = copy.deepcopy(GOOD)
        b["resources"]["led"]["pins"] = ["37", "37"]
        self.assertEqual(problems(b), [("resources/led", "Pin 37 is in this resource twice.")])
        b = copy.deepcopy(GOOD)
        b["resources"]["clk"]["io_standard"] = "LVCMOS33"
        self.assertEqual(
            problems(b), [("resources/clk/io_standard", "LVCMOS33 isn't an I/O standard for ice40 (allowed: none).")]
        )
        b = copy.deepcopy(GOOD)
        b["variants"].append(copy.deepcopy(b["variants"][0]))
        self.assertEqual(problems(b), [("variants/1/selector", "Another variant has the selector usb, flash.")])
        b = copy.deepcopy(GOOD)
        b["variants"][0]["args"] = "${PORT}"
        self.assertEqual(problems(b), [("variants/0/args", "Unknown variable ${PORT}.")])
        b = copy.deepcopy(GOOD)
        ram = copy.deepcopy(b["variants"][0])
        ram["selector"]["memory"] = "ram"
        b["variants"].insert(0, ram)
        self.assertEqual(problems(b)[0][0], "variants/0")

    def test_headers(self):
        header = {
            "type": "header",
            "positions": {
                "1": {"pin": "2"},
                "2": {"power": "GND"},
                "3": {"power": "3.3V"},
                "4": {"net": "S1"},
                "5": {"unconnected": True},
                "6": {"unknown": True},
            },
            "grid": [["1", "2", "3"], ["6", "5", "4"]],
        }
        b = copy.deepcopy(GOOD)
        b["resources"]["h"] = header
        self.assertEqual(problems(b), [])
        for change in [
            lambda h: h["positions"].update({"7": {"pin": "3", "power": "GND"}}),
            lambda h: h["positions"].update({"7": {"power": "3V3"}}),
            lambda h: h["positions"].update({"7": {"unconnected": False}}),
            lambda h: h["positions"].update({"7": None}),
            lambda h: h["positions"].update({"7 a": {"unknown": True}}),
            lambda h: h.update(positions={}),
            lambda h: h.update(pins=["2"]),
        ]:
            b = copy.deepcopy(GOOD)
            b["resources"]["h"] = copy.deepcopy(header)
            change(b["resources"]["h"])
            self.assertTrue(problems(b), b["resources"]["h"])
        b = copy.deepcopy(GOOD)
        b["resources"]["h"] = copy.deepcopy(header)
        b["resources"]["h"]["positions"]["2"] = {"pin": "2"}
        self.assertEqual(problems(b), [("resources/h", "Pin 2 is in this resource twice.")])
        b["resources"]["h"] = copy.deepcopy(header)
        b["resources"]["h"]["grid"] = [["1", "2", "9"], ["6", "5", "1"], ["4", None]]
        self.assertEqual(
            problems(b),
            [
                ("resources/h/grid", "Position 1 is in the grid twice."),
                ("resources/h/grid", "Position 9 isn't in positions."),
                ("resources/h/grid", "Position 3 isn't in the grid."),
                ("resources/h/grid", "Its rows have different lengths."),
            ],
        )

    def test_requirements(self):
        drive = {"type": "drive", "name": "en", "pins": ["2"], "level": "high", "why": "Turns the LEDs on."}
        setup = {"type": "setup", "text": "Close jumper J1."}
        b = copy.deepcopy(GOOD)
        b["requires"] = [drive]
        b["resources"]["clk"]["requires"] = [setup]
        b["resources"]["led"]["requires"] = [dict(drive, name="led_en", pins=["3"], level="low")]
        self.assertEqual(problems(b), [])
        # Schema: a known type, its required fields, a level, no empty list.
        for change in [
            lambda b: b["requires"][0].update(type="wire"),
            lambda b: b["requires"][0].pop("level"),
            lambda b: b["requires"][0].update(level="up"),
            lambda b: b["requires"][0].update(name="2en"),
            lambda b: b["requires"][0].update(pins=[]),
            lambda b: b["resources"]["clk"]["requires"][0].update(text=""),
            lambda b: b["resources"]["clk"].update(requires=[]),
        ]:
            c = copy.deepcopy(b)
            change(c)
            self.assertTrue(problems(c), c)
        # Beyond the schema: names unique on the board, pins once, I/O standard.
        c = copy.deepcopy(b)
        c["requires"][0].update(name="led", pins=["2", "2"], io_standard="LVCMOS33")
        self.assertEqual(problems(c), [
            ("requires/0/name", "Another resource or drive is named led."),
            ("requires/0/pins", "Pin 2 is in this drive twice."),
            ("requires/0/io_standard", "LVCMOS33 isn't an I/O standard for ice40 (allowed: none)."),
        ])
        c = copy.deepcopy(b)
        c["resources"]["led"]["requires"][0]["name"] = "en"
        self.assertEqual(problems(c), [("resources/led/requires/0/name", "Another resource or drive is named en.")])

    def test_ai_hints(self):
        b = copy.deepcopy(GOOD)
        b["ai_hints"] = ["A board hint."]
        b["resources"]["led"]["ai_hints"] = ["A resource hint.", "Another."]
        self.assertEqual(problems(b), [])
        # Schema: a non-empty list of non-empty single lines of at most 90
        # characters, on the board and resources only.
        for change in [
            lambda b: b.update(ai_hints=[]),
            lambda b: b.update(ai_hints="One string."),
            lambda b: b["ai_hints"].append(""),
            lambda b: b["ai_hints"].append("x" * 91),
            lambda b: b["ai_hints"].append("Two\nlines."),
            lambda b: b["variants"][0].update(ai_hints=["On a variant."]),
        ]:
            c = copy.deepcopy(b)
            change(c)
            self.assertTrue(problems(c), c)
        # The canonical format puts them last.
        first = {"ai_hints": ["h"], "name": "n", "resources": {"led": {"ai_hints": ["h"], "type": "leds"}}}
        self.assertEqual(
            check.canonical_file(first),
            '{\n  "name": "n",\n  "resources": {"led": {"type": "leds", "ai_hints": ["h"]}},\n  "ai_hints": ["h"]\n}\n',
        )

    def test_resources_may_share_pins(self):
        b = copy.deepcopy(GOOD)
        b["resources"]["pmod"] = {"type": "pmod", "pins": ["37", "2", "3", "4", "5", "6", "7", "8"]}
        self.assertEqual(problems(b), [])

    def test_sd_card(self):
        b = copy.deepcopy(GOOD)
        spi = {"type": "sd_card", "clk": "42", "cmd": "38", "dat0": "43", "dat3": "36"}
        for more in [{}, {"dat1": "31", "dat2": "28"}, {"detect": "32"}, {"detect": "32", "detect_active": "low"}]:
            b["resources"]["sd"] = {**spi, **more}
            self.assertEqual(problems(b), [], more)
        # detect_active goes only with detect.
        b["resources"]["sd"] = {**spi, "detect_active": "low"}
        self.assertTrue(problems(b))
        for left_out in ["clk", "cmd", "dat0", "dat3"]:
            b["resources"]["sd"] = {k: v for k, v in spi.items() if k != left_out}
            self.assertTrue(problems(b), left_out)

    def test_usb_direct(self):
        b = copy.deepcopy(GOOD)
        b["resources"]["usb"] = {"type": "usb_direct", "dp": "42", "dn": "38", "pull_up": "43", "pull_up_active": "high"}
        self.assertEqual(problems(b), [])
        # A fixed pull-up: no pull_up, and so no pull_up_active.
        b["resources"]["usb"] = {"type": "usb_direct", "dp": "42", "dn": "38"}
        self.assertEqual(problems(b), [])
        # pull_up_active goes with pull_up, and only with it.
        for usb in [
            {"type": "usb_direct", "dp": "42", "dn": "38", "pull_up": "43"},
            {"type": "usb_direct", "dp": "42", "dn": "38", "pull_up_active": "high"},
            {"type": "usb_direct", "dp": "42", "dn": "38", "pull_up": "43", "pull_up_active": "on"},
            {"type": "usb_direct", "dp": "42"},
        ]:
            b["resources"]["usb"] = usb
            self.assertTrue(problems(b), usb)
        # Its pins count as listed, and are in it once.
        b["resources"]["usb"] = {"type": "usb_direct", "dp": "42", "dn": "42", "pull_up": "43", "pull_up_active": "high"}
        b["resources"]["other"] = {"type": "unclassified", "pins": ["43"]}
        self.assertEqual(
            problems(b),
            [
                ("resources/other", "Pin 43 is in another resource: an unclassified resource lists only the pins no other resource lists."),
                ("resources/usb", "Pin 42 is in this resource twice."),
            ],
        )

    def test_unclassified_lists_only_unlisted_pins(self):
        b = copy.deepcopy(GOOD)
        b["resources"]["hdr"] = {"type": "header", "positions": {"1": {"pin": "5"}}}
        b["resources"]["other"] = {"type": "unclassified", "pins": ["4", "37", "5"]}
        self.assertEqual(
            problems(b),
            [
                ("resources/other", "Pin 37 is in another resource: an unclassified resource lists only the pins no other resource lists."),
                ("resources/other", "Pin 5 is in another resource: an unclassified resource lists only the pins no other resource lists."),
            ],
        )
        b["resources"]["other"]["pins"] = ["4"]
        self.assertEqual(problems(b), [])
        # With every pin in another resource, it stays, with no pins.
        b["resources"]["other"]["pins"] = []
        self.assertEqual(problems(b), [])

    def test_fpga_files(self):
        self.assertEqual(FPGA_PROBLEMS, [])
        self.assertEqual(FPGAS["ice40up5k-sg48"]["family"], "ice40")
        self.assertEqual({f["family"] for f in FPGAS.values()}, set(check.FAMILIES))
        part = {"part_number": "P", "size": "1k", "nextpnr_device": "d", "nextpnr_package": "p"}
        ice40 = {"$schema": check.fpgas_schema_url("ice40")}
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "fpgas"
            folder.mkdir()
            ecp5 = {**part, "part_number": "LFE5U-12F", "nextpnr_speed": "6"}
            (folder / "ecp5.json").write_text(json.dumps({"$schema": check.fpgas_schema_url("ecp5"), "a": ecp5}))
            (folder / "ice40.json").write_text(json.dumps({**ice40, "a": part, "b": {**part, "part_number": "ICE40HX1K"}}))
            (folder / "gw1n.json").write_text(json.dumps({"$schema": check.fpgas_schema_url("ice40"), "g": part}))
            gw2a = {"part_number": "GW1N-1", "size": "1k", "nextpnr_device": "d", "packer_device": "p"}
            (folder / "gw2a.json").write_text(json.dumps({"$schema": check.fpgas_schema_url("gowin"), "h": gw2a}))
            (folder / "artix7.json").write_text(json.dumps({"$schema": check.fpgas_schema_url("openxc7"), "B": part}))
            (folder / "gowin.json").write_text("{}")
            fpgas, found = check.load_fpgas(Path(tmp))
        self.assertEqual(sorted(fpgas), ["a", "b", "h"])
        self.assertEqual(fpgas["a"]["family"], "ecp5")
        self.assertEqual(fpgas["h"]["family"], "gw2a")
        self.assertEqual(found, [
            ("fpgas/artix7.json", "(file)", "'B' does not match '^(\\\\$schema|[a-z0-9]+(-[a-z0-9]+)*)$'"),
            ("fpgas/artix7.json", "B", "Additional properties are not allowed ('nextpnr_package' was unexpected)"),
            ("fpgas/gowin.json", "name", "'gowin' isn't one of ['artix7', 'ecp5', 'gw1n', 'gw2a', 'gw5a', 'ice40', 'spartan7', 'zynq7000']."),
            ("fpgas/gw1n.json", "$schema", "'https://www.openlogix.org/schemas/logix-fpgas-gowin-v1.json' was expected"),
            ("fpgas/gw1n.json", "g", "'packer_device' is a required property"),
            ("fpgas/gw1n.json", "g", "Additional properties are not allowed ('nextpnr_package' was unexpected)"),
            ("fpgas/gw2a.json", "h/part_number", "GW1N-1 isn't a gw2a part: its part number starts with GW2A."),
            ("fpgas/ice40.json", "a", "Also in fpgas/ecp5.json: an FPGA ID is in one file only."),
        ])
        # The schemas check fields and IDs.
        errors = check.schema_errors(check.fpgas_schema("ice40"), {**ice40, "B": {**part, "family": "ice40"}})
        self.assertEqual([w for w, _ in errors], ["(file)", "B"])
        self.assertIn("'B' does not match", errors[0][1])
        self.assertIn("'family' was unexpected", errors[1][1])

    def test_wizards(self):
        wizard_schema, groups_schema = check.wizard_schemas()
        good = json.loads((check.ROOT / "wizards/pll/wizard.json").read_text())
        folder = check.ROOT / "wizards/pll"
        groups = {"clocks": {"name": "Clocks", "description": "Clocks."}}
        self.assertEqual(check.schema_errors(wizard_schema, good), [])
        self.assertEqual(check.wizard_problems(good, folder, groups), [])
        # The schema: fields, families, and a script or a file, not both.
        for change in [
            lambda w: w.pop("description"),
            lambda w: w.update(extra=1),
            lambda w: w.update(families=["ice41"]),
            lambda w: w.update(requires=["lamp"]),
            lambda w: w.update(api=1),
            lambda w: w.update(file="pll.v"),
            lambda w: w.pop("script"),
            lambda w: w["parameters"].append({"id": "x", "label": "X", "type": "choice", "default": "a"}),
            lambda w: w["parameters"].append({"id": "x", "label": "X", "type": "net", "default": "a", "unit": "MHz"}),
            lambda w: w["parameters"].append({"id": "X", "label": "X", "type": "net", "default": "a"}),
            lambda w: w["parameters"].append({"id": "x", "label": "X", "type": "net", "default": "a", "shown_when": {"simulation": []}}),
        ]:
            w = copy.deepcopy(good)
            change(w)
            self.assertTrue(check.schema_errors(wizard_schema, w), w)
        fixed = {k: good[k] for k in ("$schema", "name", "description", "group", "api", "version", "families")}
        self.assertEqual(check.schema_errors(wizard_schema, {**fixed, "file": "uart_tx.v"}), [])
        # The rules beyond the schema.
        w = copy.deepcopy(good)
        w["group"] = "clock"
        w["script"] = "other.js"
        index = {p["id"]: i for i, p in enumerate(w["parameters"])}
        w["parameters"][index["input_mhz"]].update(default=2000)
        w["parameters"].append(dict(w["parameters"][index["output_mhz"]]))
        w["parameters"][index["module_name"]].update(default="2clk")
        w["parameters"][index["simulation"]].update(default="later")
        w["families"] = ["ice40", "ecp5"]
        w["summary"] = ["{input_mhz} to {nothing}", "plain words"]
        w["parameters"][index["pll_cell"]].update(families=["ice40", "gw1n"])
        w["parameters"][index["output_mhz"]].update(shown_when={"simulation": ["bypass"]})
        bad = sorted([index["input_mhz"], index["module_name"], index["simulation"], index["pll_cell"], index["output_mhz"],
                      len(w["parameters"]) - 1])
        self.assertEqual([p for p, _ in check.wizard_problems(w, folder, groups)], [
            "group", "script", "summary/0", "summary/1", *[f"parameters/{i}" for i in bad]])
        # A mode_for choice, right before its number, which it hides when
        # required or a port.
        fifo = json.loads((check.ROOT / "wizards/fifo/wizard.json").read_text())
        fifo_folder = check.ROOT / "wizards/fifo"
        memory = {"memory": {"name": "Memory", "description": "Memory."}}
        self.assertEqual(check.schema_errors(wizard_schema, fifo), [])
        self.assertEqual(check.wizard_problems(fifo, fifo_folder, memory), [])
        index = {p["id"]: i for i, p in enumerate(fifo["parameters"])}
        for change in [
            lambda w: w["parameters"][index["width_mode"]].update(default="optional"),
            lambda w: w["parameters"][index["width_mode"]]["choices"].pop(),
            lambda w: w["parameters"][index["width_mode"]].update(mode_for="depth"),
            lambda w: w["parameters"][index["width"]].pop("shown_when"),
            lambda w: w["parameters"][index["width"]]["shown_when"].update(depth_mode=["fixed"]),
            lambda w: w["parameters"].insert(index["width"], w["parameters"].pop(index["depth"])),
            # The label, the parameter and the port have the number's name.
            lambda w: w["parameters"][index["width"]].update(label="Size"),
            lambda w: w["parameters"][index["width_mode"]].update(label="Size as"),
            lambda w: w["parameters"][index["width_mode"]].update(help="Optional param: SIZE, a parameter."),
            lambda w: w["parameters"][index["width_mode"]].update(help="Port: size, an input."),
        ]:
            w = copy.deepcopy(fifo)
            change(w)
            self.assertIn(f"parameters/{index['width_mode']}", [p for p, _ in check.wizard_problems(w, fifo_folder, memory)], w)
        # A group's fields come together, after those with none, a mode and
        # its number in the same one.
        ids = ["width_mode", "width", "depth_mode", "depth"]
        for groups_of, allowed in (
            ("SSDD", True), ("--DD", True), ("SSSS", True), ("SS--", False), ("SD--", False), ("SDDS", False), ("-SSS", False),
        ):
            w = copy.deepcopy(fifo)
            for name, group in zip(ids, groups_of):
                if group != "-":
                    w["parameters"][index[name]]["group"] = group
            for p in w["parameters"][index["depth"] + 1:]:
                p["group"] = "Rest"
            self.assertEqual(check.schema_errors(wizard_schema, w), [])
            self.assertEqual(check.wizard_problems(w, fifo_folder, memory) == [], allowed, groups_of)
        # It may also offer the number as a port, after the other three.
        for port, allowed in ((["port"], True), (["port", "pin"], False), (["pin"], False), (["port", "random"], True), (["random"], False)):
            w = copy.deepcopy(fifo)
            w["parameters"][index["width_mode"]]["choices"] += [{"value": v, "label": v} for v in port]
            self.assertEqual(check.wizard_problems(w, fifo_folder, memory) == [], allowed, port)
        # unit_when names parameters listed before it, with values that fit them.
        with_unit = copy.deepcopy(fifo)
        with_unit["parameters"][index["depth"]]["unit_when"] = [{"when": {"width": [8]}, "unit": "bytes"}]
        self.assertEqual(check.wizard_problems(with_unit, fifo_folder, memory), [])
        for change in [
            lambda w: w["parameters"][index["depth"]]["unit_when"][0]["when"].update(nothing=[1]),
            lambda w: w["parameters"][index["depth"]]["unit_when"][0]["when"].update(width=["8"]),
            lambda w: w["parameters"][index["depth"]]["unit_when"][0]["when"].update(width_mode=["sometimes"]),
            lambda w: w["parameters"][index["width"]].update(unit_when=[{"when": {"depth": [16]}, "unit": "x"}]),
        ]:
            w = copy.deepcopy(with_unit)
            change(w)
            self.assertTrue(check.wizard_problems(w, fifo_folder, memory), w)
        # power_of_2 is only for a number whose default, min and max are powers of 2.
        for change in [
            lambda w: w["parameters"][index["depth"]].update(default=24),
            lambda w: w["parameters"][index["depth"]].update(max=65535),
            lambda w: w["parameters"][index["width"]].update(power_of_2=True, max=100),
            lambda w: w["parameters"][index["width_mode"]].update(power_of_2=True),
        ]:
            w = copy.deepcopy(fifo)
            change(w)
            self.assertTrue(check.wizard_problems(w, fifo_folder, memory), w)
        # Suggestions are numbers within min and max, powers of 2 for power_of_2,
        # listed once; board_clocks is for MHz; only a number has them or arrows.
        for change in [
            lambda w: w["parameters"][index["depth"]].update(suggestions=[24]),
            lambda w: w["parameters"][index["depth"]].update(suggestions=[2**20]),
            lambda w: w["parameters"][index["depth"]].update(suggestions=[16, 16]),
            lambda w: w["parameters"][index["depth"]].update(suggestions="board_clocks"),
            lambda w: w["parameters"][index["width_mode"]].update(arrows=False),
            lambda w: w["parameters"][index["width_mode"]].update(suggestions=[1]),
        ]:
            w = copy.deepcopy(fifo)
            change(w)
            self.assertTrue(check.wizard_problems(w, fifo_folder, memory), w)
        w = copy.deepcopy(fifo)
        w["parameters"][index["depth"]].update(suggestions=[16, {"value": 1024, "label": "1K"}])
        w["parameters"][index["width"]].update(arrows=False)
        self.assertEqual(check.wizard_problems(w, fifo_folder, memory), [])
        # module_name comes first.
        w = copy.deepcopy(good)
        w["parameters"].insert(1, w["parameters"].pop(0))
        self.assertEqual([p for p, _ in check.wizard_problems(w, folder, groups)], ["parameters/0"])
        # The groups.
        self.assertEqual(check.schema_errors(groups_schema, {"$schema": check.GROUPS_SCHEMA, **groups}), [])
        self.assertTrue(check.schema_errors(groups_schema, {"$schema": check.GROUPS_SCHEMA, "Clocks": groups["clocks"]}))
        self.assertTrue(check.schema_errors(groups_schema, {"$schema": check.GROUPS_SCHEMA, "io": {"name": "I/O"}}))

    def test_canonical_format(self):
        text = check.canonical_file({"a": {"b": [1, 2]}, "c": ["x" * 120]})
        self.assertEqual(text, '{\n  "a": {"b": [1, 2]},\n  "c": [\n    "' + "x" * 120 + '"\n  ]\n}\n')
        self.assertEqual(check.canonical_file({}), "{}\n")


if __name__ == "__main__":
    unittest.main()
