# Wizards

A Wizard makes a module for a design from what the user chooses, such as
a PLL from the frequencies wanted. Logix Catalog holds them, next to the
boards, in `wizards/`, and Logix Engine runs them for every client
(Logix IDE's Tools > Wizards, AI agents, scripts) through its
`get_wizards` and `run_wizard` tools. A new Wizard, or a fix to one, needs
only a pull request here and a catalog release: no engine release.

This page is for contributors adding or changing a Wizard. The format and
the script API are public: once released, they only grow, so Wizards
written for them keep working.

## A Wizard's folder

Each Wizard has a folder, `wizards/<id>/`, named by its ID: lowercase
letters, digits and underscores, starting with a letter (`pll`). The ID
never changes once released; clients remember Wizards by it.

- `wizard.json`: what it is and what the user chooses
  ([schema](https://www.openlogix.org/schemas/logix-wizard-v1.json)).
- A Wizard that computes its module has a script, `wizard.js`, and its
  tests, `tests.json`.
- A fixed module (a Wizard with no parameters) has a Verilog file instead
  of a script, such as `uart_tx.v`, which the engine gives as it is.

## wizard.json

The PLL Wizard's, shortened:

```json
{
  "$schema": "https://www.openlogix.org/schemas/logix-wizard-v1.json",
  "name": "PLL Wizard",
  "description": "Makes a clock of the frequency you want from the board's clock, with the FPGA's PLL (phase-locked loop).",
  "group": "clocks",
  "api": 1,
  "version": 1,
  "families": ["ice40", "ecp5", "gw1n", "gw2a", "gw5a", "artix7", "spartan7", "zynq7000"],
  "requires": ["clock"],
  "script": "wizard.js",
  "parameters": [
    {"id": "output_mhz", "label": "Wanted clock", "type": "number", "unit": "MHz", "default": 48},
    {"id": "output_net", "label": "Output net", "type": "net", "default": "clk_pll"},
    {
      "id": "code",
      "label": "Code style",
      "type": "choice",
      "default": "snippet",
      "choices": [
        {"value": "snippet", "label": "Direct instantiation"},
        {"value": "module", "label": "Wrapper module"}
      ]
    }
  ]
}
```

| Field | What it holds |
| --- | --- |
| `name` | Its name for people, such as "PLL Wizard". |
| `description` | One plain sentence saying what it makes: hover text, and the first line of its form. |
| `group` | Its group, one of `wizards/groups.json`'s. |
| `api` | The script API it's written for: `1`. |
| `version` | The version of its parameters, `1` at first (below). |
| `families` | The FPGA families it works on (`fpgas/<family>.json`'s names). |
| `requires` | Optional: the resource types the board must have, such as `clock`. |
| `script` or `file` | Its script, or a fixed module's Verilog file: exactly one. |
| `parameters` | What the user chooses, in the form's order (only with a script). |

A parameter has an `id` (its key in the parameters the script gets), a
`label`, a `type`, a `default` and, optionally, a `help` line. Types:

- `number`, with an optional `unit`, `min` and `max`;
- `net`, a Verilog name, such as a clock's net;
- `choice`, one of its `choices`, each a `value`, a `label` and an
  optional `help`;
- `text`, any line of text; `boolean`, on or off.

A parameter that only some of the Wizard's families need, such as the
iCE40 PLL's input, has a `families` list. On a board of another family,
the engine leaves it out of the form and the script doesn't get it, so
the script treats a missing value as its default.

A parameter that only some values of a choice need has `shown_when`:
each key names a choice parameter listed before it, with the values it's
shown for. The PLL Wizard's nets have `{"code": ["snippet"]}`, since a
wrapper module's ports have their own names. Hosts hide the parameter
otherwise, and the engine leaves its value out of what the script gets
and of the code's marks, so the script uses a value of its own.

The engine offers a Wizard as unavailable, with a reason the client
shows, when the board's FPGA isn't in `families` or the board lacks a
`requires` type. It checks both without running the script.

## Groups

`wizards/groups.json` lists the groups, one level, by what their Wizards
do: Clocks, Memory, I/O, Communication, Math and Debug. Each has an ID,
a `name` and a one-line `description`. Clients show only the groups that
have a Wizard. A new group is a change to this file, rarely needed.

## The script API (api 1)

Logix Engine runs a Wizard's script in a sandbox (QuickJS): plain
JavaScript (ES2020), with no files or network, and a time limit. Its
output depends only on its inputs: no time or random numbers. The script
defines three functions:

- `available(context)`: `null`, or a short reason the Wizard can't be used
  for this board, such as "The iCE40 LP384 has no PLL." The engine calls it
  after its own `families` and `requires` checks.
- `defaults(context)`: better starting values for this board than
  `wizard.json`'s `default`s, by parameter ID, such as the board's clock
  and its frequency. It returns only the ones it changes (or `{}`).
- `run(parameters, context)`: makes the module. `parameters` has every
  parameter's value, by ID. It returns either `{ "error": "<reason>" }`,
  for parameters it can't use, or:

| Field | What it holds |
| --- | --- |
| `text` | The Verilog: a snippet to paste, or a whole file. |
| `file` | Optional: the file name `text` is meant for, such as `pll.v`. |
| `instantiation` | Optional, with `file`: how to use the module, to paste where it's needed. |
| `results` | Optional: what it worked out, a list of `{id, label, value, unit}`, such as the frequency the PLL really makes, with `emphasize: true` on one people should notice, such as a frequency other than the one asked for. |
| `warnings` | Optional: lines the user should read, such as a frequency outside the PLL's range. |

The engine writes no files: it returns them, and the client decides where
they go (Logix IDE copies the text, or adds the file to the project).
Text and messages are for people, in plain words. Generated code follows
Open Logix's rules for HDL code: every register starts at 0, no reset
unless the design needs one, and no x in a simulation.
Its lines are at most 80 characters, indentation included: a long
comment is broken where it reads well, not left for an editor to wrap
(the tests check it). Only a long name given in the form, such as a net's,
may push a line of code past it. Comments say what the code doesn't
show: never a cell's name, its parameters' values or which ports are
unused. Numbers are written in decimal (`7'd63`); binary or hex only for
a bit pattern.
Code that differs between a build and a simulation uses
`` `ifdef SYNTHESIZE ``, which Logix Engine defines in builds (and in lint,
unless asked not to) and never in testbenches.

`context` tells the script about the board:

```json
{
  "family": "ice40",
  "fpga": {"id": "ice40up5k-sg48", "part_number": "iCE40UP5K-SG48", "nextpnr_device": "up5k"},
  "board": {
    "id": "icesugar-1-5",
    "name": "iCESugar v1.5",
    "clocks": [{"name": "clk", "pin": "35", "mhz": 12, "pll_pad": true}]
  }
}
```

`fpga` has the FPGA's `id` and `part_number`, and its `nextpnr_device`
and `packer_device` where its family has them. `board.clocks` lists the
board's clock resources, with `pll_pad: true` on a clock wired to the pin
the iCE40's PLL takes its input from, which the engine works out. The PLL
Wizard's PLL input, Automatic, uses it to choose between the PLL's own
pin (`SB_PLL40_PAD`) and the clock network (`SB_PLL40_CORE`): each builds
only for its kind of pin. Automatic follows where the board's clock (the
one the form starts with) is wired, never the input net's name, and the
results and a comment line in the code say which it chose and why. Its
other choices set one or the other, for a design whose clock comes in
another way. For a
custom board or a bare FPGA, `board` may have an empty `id` and `name`.
Later API versions may add fields; scripts ignore those they don't know.

## Editing a Wizard's code again

Logix Engine puts what a Wizard makes (`text`) between two marker lines,
and writes the values it was made with between them, so the code can be
opened in its Wizard again, filled in as it was, and made again in place
(Logix IDE: Tools > Wizards > Edit Wizard Code). A script doesn't write
the markers or say which Wizard made the code: the engine does.

```verilog
// ---- Open Logix PLL Wizard: begin ----
// To change this code, edit it with its Wizard (Logix IDE: Tools > Wizards > Edit Wizard Code).
// {
//   "wizard": "pll",
//   "version": 1,
//   "parameters": {
//     "input_mhz": 12,
//     "output_mhz": 48,
//     ...
//   }
// }
// 12 MHz in, 48 MHz wanted, 48 MHz out.
// ...
// ---- Open Logix PLL Wizard: end (#3f9a) ----
```

`wizard` is the Wizard's ID (its folder's name) and `version` its
`wizard.json`'s `version`; `parameters` has every value, defaults
included, in the form's order. The end line has a short checksum of the
code after the values, so a client can tell code changed by hand and warn
before replacing it. Logix Engine's tool API (`find_wizard_code`) owns
the format.

A Wizard's `version` goes up by one when a parameter is renamed or its
values change meaning, never for a new parameter (code made before it
gets its default). An ID is never reused for another Wizard.

## Tests

Every script has tests in `tests.json`, which `tools/test_wizards.mjs`
runs in Node.js the way the engine runs the script (`scripts/test.sh` and
CI run it). A test names a board (or an FPGA and its clocks), the
parameters it sets, and what it expects: results (and which are
emphasized), text the output contains or lacks, the file name, an error or the
reason it's unavailable. The
PLL Wizard's tests check every family's settings against the tools that
build them (icepll, ecppll, apycula, openXC7).

```json
{
  "name": "Arty A7, 48 MHz",
  "board": "arty-a7-35t",
  "parameters": {"output_mhz": 48},
  "expect": {"results": {"output_mhz": 48}, "contains": ["CLKFBOUT_MULT = 12", "BUFG"]}
}
```

Logix Engine's own tests then build each Wizard's output with the real
tools, for a board of each family it names.
