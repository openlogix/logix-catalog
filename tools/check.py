#!/usr/bin/env python3
"""Checks Logix Catalog: every board file, FPGA file and Wizard against its schema,
the rules the schemas can't express, and the canonical formatting.

    tools/check.py          check everything, exit 1 on any problem
    tools/check.py --fix    also rewrite files in the canonical format

Problems print as "<file>: <where>: <what>", one per line.
"""

import json
import re
import sys
from pathlib import Path

import jsonschema

ROOT = Path(__file__).resolve().parent.parent
BOARD_SCHEMA = "https://www.openlogix.org/schemas/logix-board-v1.json"
GROUPS_SCHEMA = "https://www.openlogix.org/schemas/logix-wizard-groups-v1.json"


def fpgas_schema_url(schema):
    """The address of an FPGA schema, which the FPGA files that use it name."""
    return f"https://www.openlogix.org/schemas/logix-fpgas-{schema}-v1.json"

# The FPGA families, one file each, fpgas/<family>.json: each family's
# schema, shared by the families whose FPGAs have the same fields, and the
# start of its part numbers.
FAMILIES = {
    "ice40": ("ice40", ("ICE40", "ICE5")),
    "ecp5": ("ecp5", ("LFE5",)),
    "gw1n": ("gowin", ("GW1N",)),
    "gw2a": ("gowin", ("GW2A",)),
    "gw5a": ("gowin", ("GW5A",)),
    "artix7": ("openxc7", ("XC7A",)),
    "spartan7": ("openxc7", ("XC7S",)),
    "zynq7000": ("openxc7", ("XC7Z",)),
}
# The I/O standards each schema's families' pin files can name. iCE40 pin
# files have no per-pin standard.
SEVEN = {"LVCMOS33", "LVCMOS25", "LVCMOS18", "LVCMOS15", "LVCMOS12", "LVTTL", "LVDS", "SSTL15", "SSTL135"}
IO_STANDARDS = {
    "ice40": set(),
    "ecp5": SEVEN - {"LVTTL"},
    "gowin": SEVEN,
    "openxc7": SEVEN,
}


def io_standards(family):
    """The I/O standards a family's pin files can name."""
    return IO_STANDARDS[FAMILIES[family][0]]
TEMPLATE_VARIABLES = {"VID", "PID", "BUS", "DEV", "SERIAL_NUM", "USB_PATH", "BITSTREAM"}
WIDTH = 100


def flat(value):
    return json.dumps(value, ensure_ascii=False, separators=(", ", ": "))


def canonical(value, indent=0, prefix=""):
    """The canonical text of a JSON value whose line starts at column
    `indent` with `prefix` (such as a key) before it: two-space indents, and
    any object or array that fits on its line within WIDTH columns written on
    one line. The whole file's top level is always expanded."""
    one = flat(value)
    if not isinstance(value, (dict, list)) or not value:
        return prefix + one
    if indent > 0 and indent + len(prefix) + len(one) <= WIDTH:
        return prefix + one
    pad = " " * (indent + 2)
    if isinstance(value, dict):
        items = [pad + canonical(v, indent + 2, json.dumps(k, ensure_ascii=False) + ": ").lstrip(" ") for k, v in value.items()]
        open_, close = "{", "}"
    else:
        items = [pad + canonical(v, indent + 2) for v in value]
        open_, close = "[", "]"
    return prefix + open_ + "\n" + ",\n".join(items) + "\n" + " " * indent + close


def hints_last(value):
    """The value with every object's `ai_hints` moved to its end."""
    if isinstance(value, list):
        return [hints_last(v) for v in value]
    if not isinstance(value, dict):
        return value
    out = {k: hints_last(v) for k, v in value.items() if k != "ai_hints"}
    if "ai_hints" in value:
        out["ai_hints"] = value["ai_hints"]
    return out


def canonical_file(value):
    """A file's canonical text: `canonical`, with `ai_hints` last in every
    object."""
    return canonical(hints_last(value)) + "\n"


def schema():
    """The board schema's validator."""
    board = json.loads((ROOT / "schemas/logix-board-v1.json").read_text())
    return jsonschema.Draft202012Validator(board)


def fpgas_schema(schema):
    """The validator of an FPGA schema's files."""
    s = json.loads((ROOT / f"schemas/logix-fpgas-{schema}-v1.json").read_text())
    return jsonschema.Draft202012Validator(s)


def wizard_schemas():
    """The validators of a Wizard's wizard.json and of wizards/groups.json."""
    w = json.loads((ROOT / "schemas/logix-wizard-v1.json").read_text())
    g = json.loads((ROOT / "schemas/logix-wizard-groups-v1.json").read_text())
    return jsonschema.Draft202012Validator(w), jsonschema.Draft202012Validator(g)


MODES = ["hard_coded", "optional", "required"]
# A Wizard may also offer the number as an input port of its module.
MODES_WITH_PORT = [*MODES, "port"]
# Or let the module make the number itself, from noise in the FPGA.
MODES_WITH_RANDOM = [*MODES_WITH_PORT, "random"]


# Ports named otherwise than their number, for a really good reason: the
# DDS's step is a phase step, not a frequency.
PORT_NAMES = {("dds_frequency", "step")}
UNITS = {"hz", "khz", "mhz", "ms", "us"}


def name_problems(p, number, wizard_id):
    """What's wrong with the names of `number`, which the choice `p` makes
    a parameter or a port: its label, parameter and port have one name."""
    def words(name):
        return [w for w in name.lower().split("_") if w not in UNITS]

    out = []
    name = words(number["id"])
    for param in re.findall(r"param: ([A-Z0-9_]+)", p.get("help", "")):
        if words(param) != name:
            out.append(f"The parameter {param} isn't named as its number, {number['id']}.")
    for port in re.findall(r"Port: (\w+)", p.get("help", "")):
        if words(port) != name and (f"{wizard_id}_{number['id']}", port) not in PORT_NAMES:
            out.append(f"The port {port} isn't named as its number, {number['id']}.")
    label = number["label"].lower().split()
    if not all(w in label for w in name):
        out.append(f"The label {number['label']!r} doesn't have the name of its number, {number['id']}.")
    if p["label"] != f"{number['label']} as":
        out.append(f"The label {p['label']!r} must be {number['label'] + ' as'!r}.")
    return out


def mode_problems(p, number):
    """What's wrong with a mode_for choice `p`, followed by `number`."""
    out = []
    if p["type"] != "choice" or [c["value"] for c in p.get("choices", [])] not in (MODES, MODES_WITH_PORT, MODES_WITH_RANDOM) or p["default"] not in ("hard_coded", "port"):
        # Port by default is for a number that's usually an input, such as
        # the Multiplier's B and C.
        out.append("A mode_for parameter is a choice of hard_coded, optional, required and, where it helps, port, then random, in that order, hard_coded or port by default.")
    if not number or number["id"] != p["mode_for"] or number["type"] != "number":
        out.append(f"mode_for names {p['mode_for']!r}, which must be the number parameter right after it.")
    elif number.get("shown_when") != {**p.get("shown_when", {}), p["id"]: ["hard_coded", "optional"]}:
        # The number shows with its mode (the mode's own shown_when), and
        # not when it's required, a port or random.
        out.append(f"{number['id']} needs shown_when {{{p['id']!r}: ['hard_coded', 'optional']}}, plus its mode's shown_when.")
    return out


def wizard_problems(wizard, folder, groups):
    """The rules wizard.json's schema can't express, as (where, what): a
    known group, its files in its folder, its tests (a script's), and
    summary parts that name its parameters, and parameters whose ids,
    defaults, choices, families, shown_when and unit_when fit."""
    out = []
    if wizard["group"] not in groups:
        out.append(("group", f"Unknown group {wizard['group']!r}: wizards/groups.json lists the groups."))
    for field in ("script", "file"):
        if field in wizard and not (folder / wizard[field]).is_file():
            out.append((field, f"No file {wizard[field]} in the Wizard's folder."))
    if "script" in wizard and not (folder / "tests.json").is_file():
        out.append(("(file)", "A Wizard with a script needs its tests, tests.json (tools/test_wizards.mjs runs them)."))
    ids = {p["id"] for p in wizard.get("parameters", [])}
    for i, part in enumerate(wizard.get("summary", [])):
        names = re.findall(r"\{([^{}]*)\}", part)
        if not names:
            out.append((f"summary/{i}", "A summary part names no parameter, as {id}."))
        for name in names:
            if name not in ids:
                out.append((f"summary/{i}", f"{{{name}}} isn't one of the Wizard's parameters."))
    params = wizard.get("parameters", [])
    if params and params[0]["id"] != "module_name":
        out.append(("parameters/0", "The first parameter must be module_name, the module's name."))
    seen = set()
    for i, p in enumerate(params):
        where = f"parameters/{i}"
        if p["id"] in seen:
            out.append((where, f"Two parameters named {p['id']!r}."))
        seen.add(p["id"])
        for f in p.get("families", []):
            if f not in wizard["families"]:
                out.append((where, f"The {f} family isn't one of the Wizard's families."))
        earlier = {q["id"]: q for q in wizard["parameters"][:i]}
        for key, values in p.get("shown_when", {}).items():
            q = earlier.get(key)
            if not q or q["type"] != "choice":
                out.append((where, f"shown_when names {key!r}, which isn't a choice parameter listed before it."))
                continue
            for v in values:
                if v not in [c["value"] for c in q["choices"]]:
                    out.append((where, f"shown_when gives {v!r}, which isn't one of {key}'s choices."))
        for j, entry in enumerate(p.get("unit_when", [])):
            if p["type"] != "number":
                out.append((where, "Only a number has unit_when."))
                break
            for key, values in entry["when"].items():
                q = earlier.get(key)
                if not q:
                    out.append((where, f"unit_when/{j} names {key!r}, which isn't a parameter listed before it."))
                    continue
                for v in values:
                    if q["type"] == "choice" and v not in [c["value"] for c in q["choices"]]:
                        out.append((where, f"unit_when/{j} gives {v!r}, which isn't one of {key}'s choices."))
                    elif q["type"] == "number" and not isinstance(v, (int, float)):
                        out.append((where, f"unit_when/{j} gives {v!r} for {key}, a number."))
        if p.get("power_of_2"):
            if p["type"] != "number":
                out.append((where, "Only a number has power_of_2."))
            else:
                for key in ("default", "min", "max"):
                    v = p.get(key)
                    if v is not None and not (isinstance(v, int) and v > 0 and v & (v - 1) == 0):
                        out.append((where, f"power_of_2 needs a power of 2 as its {key}, not {v!r}."))
        if ("suggestions" in p or "arrows" in p) and p["type"] != "number":
            out.append((where, "Only a number has suggestions or arrows."))
        elif isinstance(p.get("suggestions"), list):
            values = [v["value"] if isinstance(v, dict) else v for v in p["suggestions"]]
            if len(set(values)) != len(values):
                out.append((where, "A suggestion is listed twice."))
            for v in values:
                if ("min" in p and v < p["min"]) or ("max" in p and v > p["max"]):
                    out.append((where, f"The suggestion {v!r} is outside min and max."))
                elif p.get("power_of_2") and not (v == int(v) and int(v) > 0 and int(v) & (int(v) - 1) == 0):
                    out.append((where, f"The suggestion {v!r} isn't a power of 2, which power_of_2 needs."))
        elif p.get("suggestions") == "board_clocks" and p.get("unit") != "MHz":
            out.append((where, "board_clocks gives clocks in MHz: its unit must be MHz."))
        # A group's fields come together, after the fields with none.
        before = [q.get("group") for q in params[:i]]
        if before and p.get("group") != before[-1] and (p.get("group") is None or p["group"] in before):
            out.append((where, "A group's fields come one after the other, after the fields with none."))
        if "mode_for" in p and i + 1 < len(params) and params[i + 1].get("group") != p.get("group"):
            out.append((where, "A mode is in its number's group."))
        if "mode_for" in p:
            number = params[i + 1] if i + 1 < len(params) else None
            problems = mode_problems(p, number)
            out.extend((where, what) for what in problems or name_problems(p, number, folder.name))
        if p["type"] == "number":
            if "min" in p and "max" in p and p["min"] > p["max"]:
                out.append((where, "min is more than max."))
            if ("min" in p and p["default"] < p["min"]) or ("max" in p and p["default"] > p["max"]):
                out.append((where, "The default is outside min to max."))
        if p["type"] == "choice":
            values = [c["value"] for c in p["choices"]]
            if len(set(values)) != len(values):
                out.append((where, "Two choices with the same value."))
            if p["default"] not in values:
                out.append((where, "The default isn't one of the choices."))
        if p["type"] == "net" and not (isinstance(p["default"], str) and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_$]*", p["default"])):
            out.append((where, "The default isn't a Verilog name."))
        if p["type"] in ("text", "net") and not isinstance(p["default"], str):
            out.append((where, "The default is a string."))
        if p["type"] == "boolean" and not isinstance(p["default"], bool):
            out.append((where, "The default is true or false."))
    return out


def check_wizards(fix=False):
    """Every Wizard's problems, and wizards/groups.json's, as "<file>:
    <where>: <what>" lines, and their JSON files, to check their format."""
    problems = []
    folder = ROOT / "wizards"
    if not folder.is_dir():
        return problems, []
    wizard_validator, groups_validator = wizard_schemas()
    files = []
    groups = {}
    path = folder / "groups.json"
    rel = path.relative_to(ROOT)
    try:
        data = json.loads(path.read_text())
        files.append(path)
        errors = schema_errors(groups_validator, data)
        problems += [f"{rel}: {w}: {t}" for w, t in errors]
        if not errors:
            groups = {k: v for k, v in data.items() if k != "$schema"}
    except FileNotFoundError:
        problems.append(f"{rel}: (file): Missing: it lists the Wizards' groups.")
    except json.JSONDecodeError as e:
        problems.append(f"{rel}: line {e.lineno}: {e.msg}")
    for sub in sorted(p for p in folder.iterdir() if p.is_dir()):
        path = sub / "wizard.json"
        rel = path.relative_to(ROOT)
        if not re.fullmatch(r"[a-z][a-z0-9_]*", sub.name):
            problems.append(f"{sub.relative_to(ROOT)}: name: A Wizard ID uses lowercase letters, digits and underscores, and starts with a letter.")
        try:
            wizard = json.loads(path.read_text())
        except FileNotFoundError:
            problems.append(f"{rel}: (file): Missing: every folder in wizards/ is a Wizard.")
            continue
        except json.JSONDecodeError as e:
            problems.append(f"{rel}: line {e.lineno}: {e.msg}")
            continue
        files.append(path)
        errors = schema_errors(wizard_validator, wizard)
        problems += [f"{rel}: {w}: {t}" for w, t in errors]
        if not errors:
            problems += [f"{rel}: {w}: {t}" for w, t in wizard_problems(wizard, sub, groups)]
        tests = sub / "tests.json"
        if tests.is_file():
            try:
                json.loads(tests.read_text())
                files.append(tests)
            except json.JSONDecodeError as e:
                problems.append(f"{tests.relative_to(ROOT)}: line {e.lineno}: {e.msg}")
    return problems, files


def schema_errors(validator, data):
    """A validator's errors, as (where, what), in file order."""
    errors = sorted(validator.iter_errors(data), key=lambda e: [str(p) for p in e.absolute_path])
    return [("/".join(str(p) for p in e.absolute_path) or "(file)", e.message) for e in errors]


def resource_pins(r):
    """A resource's pins, as (field, pin) pairs, nulls left out."""
    out = []
    for field in ("pin", "red", "green", "blue", "tx", "rx", "rts", "cts", "cs", "clk", "mosi", "miso", "wp", "hold", "dp", "dn", "pull_up"):
        if field in r:
            out.append((field, r[field]))
    for field in ("pins", "leds"):
        for i, p in enumerate(r.get(field, [])):
            if p is not None:
                out.append((f"{field}/{i}", p))
    for color, p in r.get("colors", {}).items():
        out.append((f"colors/{color}", p))
    for pid, pos in r.get("positions", {}).items():
        if "pin" in pos:
            out.append((f"positions/{pid}/pin", pos["pin"]))
    return out


def grid_problems(name, r):
    """A header's grid: every position once, no unknown IDs, rows of one length."""
    out = []
    grid = r.get("grid")
    if grid is None:
        return out
    at = f"resources/{name}/grid"
    ids = [i for row in grid for i in row if i is not None]
    for i in sorted({i for i in ids if ids.count(i) > 1}):
        out.append((at, f"Position {i} is in the grid twice."))
    for i in sorted(set(ids) - set(r["positions"])):
        out.append((at, f"Position {i} isn't in positions."))
    for i in sorted(set(r["positions"]) - set(ids)):
        out.append((at, f"Position {i} isn't in the grid."))
    if len({len(row) for row in grid}) > 1:
        out.append((at, "Its rows have different lengths."))
    return out


def board_problems(board, fpgas):
    """The problems the schema can't express, as (where, what) pairs."""
    out = []
    fpga = fpgas.get(board.get("fpga_id"))
    if fpga is None:
        out.append(("fpga_id", f"{board.get('fpga_id')!r} isn't in fpgas/."))
    family = fpga["family"] if fpga else None
    variants = board.get("variants", [])
    seen = set()
    for i, v in enumerate(variants):
        sel = (v["selector"]["connection"], v["selector"]["memory"])
        if sel in seen:
            out.append((f"variants/{i}/selector", f"Another variant has the selector {sel[0]}, {sel[1]}."))
        seen.add(sel)
        for var in re.findall(r"\$\{([^}]*)\}", v["args"]):
            if var not in TEMPLATE_VARIABLES:
                out.append((f"variants/{i}/args", f"Unknown variable ${{{var}}}."))
    if any(v["selector"]["memory"] == "flash" for v in variants) and variants[0]["selector"]["memory"] != "flash":
        out.append(("variants/0", "The default variant, the first, must write flash when the board has a flash variant."))
    out += requirement_problems(board, family)
    # An unclassified resource lists only the pins no other resource lists
    # (the user's rule, 2026-12-07); Logix Engine's tests check, with the
    # FPGA's own pin list, that it lists all of them.
    resources = board.get("resources", {})
    listed = {p for r in resources.values() if r["type"] != "unclassified" for _, p in resource_pins(r)}
    for name, r in resources.items():
        if r["type"] == "unclassified":
            for p in [p for _, p in resource_pins(r) if p in listed]:
                out.append((f"resources/{name}", f"Pin {p} is in another resource: an unclassified resource lists only the pins no other resource lists."))
    for name, r in board.get("resources", {}).items():
        pins = resource_pins(r)
        dup = {p for _, p in pins if [q for _, q in pins].count(p) > 1}
        for p in sorted(dup):
            out.append((f"resources/{name}", f"Pin {p} is in this resource twice."))
        out += grid_problems(name, r)
        std = r.get("io_standard")
        if std is not None and family is not None and std not in io_standards(family):
            allowed = ", ".join(sorted(io_standards(family))) or "none"
            out.append((f"resources/{name}/io_standard", f"{std} isn't an I/O standard for {family} (allowed: {allowed})."))
        # ECP5 and Xilinx pin files name every pin's I/O standard.
        if std is None and family is not None and FAMILIES[family][0] in ("ecp5", "openxc7"):
            out.append((f"resources/{name}", f"An I/O standard is needed: {family} pin files name one for every pin."))
    return out


def requirement_problems(board, family):
    """Problems in the board's and its resources' `requires`: a drive's
    name is a port name no resource or other drive has, its pins are in it
    once, and its I/O standard fits the FPGA family."""
    out = []
    names = set(board.get("resources", {}))
    places = [("requires", board.get("requires", []))]
    places += [(f"resources/{n}/requires", r.get("requires", [])) for n, r in board.get("resources", {}).items()]
    for where, reqs in places:
        for i, q in enumerate(reqs):
            if q["type"] != "drive":
                continue
            at = f"{where}/{i}"
            if q["name"] in names:
                out.append((f"{at}/name", f"Another resource or drive is named {q['name']}."))
            names.add(q["name"])
            dup = {p for p in q["pins"] if q["pins"].count(p) > 1}
            for p in sorted(dup):
                out.append((f"{at}/pins", f"Pin {p} is in this drive twice."))
            std = q.get("io_standard")
            if std is not None and family is not None and std not in io_standards(family):
                allowed = ", ".join(sorted(io_standards(family))) or "none"
                out.append((f"{at}/io_standard", f"{std} isn't an I/O standard for {family} (allowed: {allowed})."))
    return out


def load_fpgas(root=ROOT):
    """The FPGAs of every fpgas/<family>.json, by ID, each with its `family`
    taken from its file's name, and the problems found, as (file, where,
    what)."""
    fpgas, problems = {}, []
    for path in sorted((root / "fpgas").glob("*.json")):
        rel = str(path.relative_to(root))
        family = path.stem
        if family not in FAMILIES:
            problems.append((rel, "name", f"{family!r} isn't one of {sorted(FAMILIES)}."))
            continue
        schema_name, prefixes = FAMILIES[family]
        try:
            entries = json.loads(path.read_text())
        except json.JSONDecodeError as e:
            problems.append((rel, f"line {e.lineno}", e.msg))
            continue
        found = schema_errors(fpgas_schema(schema_name), entries)
        problems += [(rel, w, t) for w, t in found]
        if found:
            continue
        for fid, f in entries.items():
            if fid == "$schema":
                continue
            if fid in fpgas:
                problems.append((rel, fid, f"Also in fpgas/{fpgas[fid]['family']}.json: an FPGA ID is in one file only."))
                continue
            if not f["part_number"].startswith(prefixes):
                problems.append((rel, f"{fid}/part_number", f"{f['part_number']} isn't a {family} part: its part number starts with {' or '.join(prefixes)}."))
            fpgas[fid] = {"family": family, **f}
    return fpgas, problems


def check(fix=False):
    """All problems, as "<file>: <where>: <what>" lines."""
    problems = []
    board_validator = schema()
    fpgas, fpga_found = load_fpgas()
    problems += [f"{p}: {w}: {t}" for p, w, t in fpga_found]
    fpga_files = sorted((ROOT / "fpgas").glob("*.json"))
    board_files = sorted((ROOT / "boards").glob("*.json"))
    for path in board_files:
        rel = path.relative_to(ROOT)
        bid = path.stem
        if not re.fullmatch(r"[a-z0-9-]+", bid):
            problems.append(f"{rel}: name: A board ID uses lowercase letters, digits and dashes.")
        try:
            board = json.loads(path.read_text())
        except json.JSONDecodeError as e:
            problems.append(f"{rel}: line {e.lineno}: {e.msg}")
            continue
        errors = sorted(board_validator.iter_errors(board), key=lambda e: list(e.absolute_path))
        for e in errors:
            where = "/".join(str(p) for p in e.absolute_path) or "(file)"
            problems.append(f"{rel}: {where}: {e.message}")
        if not errors:
            problems += [f"{rel}: {w}: {t}" for w, t in board_problems(board, fpgas)]
    wizard_found, wizard_files = check_wizards()
    problems += wizard_found
    for path in fpga_files + board_files + wizard_files:
        text = path.read_text()
        try:
            want = canonical_file(json.loads(text))
        except json.JSONDecodeError:
            continue
        if text != want:
            if fix:
                path.write_text(want)
            else:
                problems.append(f"{path.relative_to(ROOT)}: (file): Not in the canonical format: run tools/check.py --fix.")
    return problems


def main():
    problems = check(fix="--fix" in sys.argv[1:])
    for p in problems:
        print(p)
    boards = len(list((ROOT / "boards").glob("*.json")))
    if problems:
        print(f"{len(problems)} problems.")
        sys.exit(1)
    wizards = len([p for p in (ROOT / "wizards").glob("*/wizard.json")])
    print(f"All {boards} boards and {wizards} Wizard{'' if wizards == 1 else 's'} are fine.")


if __name__ == "__main__":
    main()
