# Wizards

A Wizard makes a module for a design from what the user chooses, such as
a PLL from the frequencies wanted. Logix Catalog holds them, next to the
boards, in `wizards/`, and Logix Engine runs them for every client
(Logix IDE's Project > Add Wizard Module, AI agents, scripts) through its
`get_wizards` and `run_wizard` tools. A new Wizard, or a fix to one, needs
only a pull request here and a catalog release: no engine release.

This page is for contributors adding or changing a Wizard. The format and
the script API are public: within a version of the API (`api`, below) they
only grow, so Wizards written for them keep working.

## A Wizard's folder

Each Wizard has a folder, `wizards/<id>/`, named by its ID: lowercase
letters, digits and underscores, starting with a letter (`pll`). The ID
never changes once released; clients remember Wizards by it.

- `wizard.json`: what it is and what the user chooses
  ([schema](https://www.openlogix.org/schemas/logix-wizard-v1.json)).
- A Wizard that computes its module has a script, `wizard.js`, and its
  tests, `tests.json`. The script extends the class `Wizard` of
  `wizards/base.js`, which every Wizard shares.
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
  "api": 2,
  "context": 1,
  "version": 4,
  "families": ["ice40", "ecp5", "gw1n", "gw2a", "gw5a", "artix7", "spartan7", "zynq7000"],
  "requires": ["clock"],
  "script": "wizard.js",
  "parameters": [
    {"id": "output_mhz", "label": "Output", "type": "number", "unit": "MHz", "default": 48},
    {
      "id": "simulation",
      "label": "In simulation",
      "type": "choice",
      "default": "bypass",
      "choices": [
        {"value": "bypass", "label": "Pass through"},
        {"value": "exact", "label": "Make the exact clock"},
        {"value": "none", "label": "Nothing"}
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
| `api` | The script API it's written for: `2`. |
| `context` | The Wizard context version its script needs (below): `1`, the default. |
| `version` | The version of its parameters, `1` at first (below). |
| `families` | The FPGA families it works on (`fpgas/<family>.json`'s names). |
| `requires` | Optional: the resource types the board must have, such as `clock`. |
| `script` or `file` | Its script, or a fixed module's Verilog file: exactly one. |
| `parameters` | What the user chooses, in the form's order (only with a script): the module's name, `module_name`, first. |
| `summary` | Optional: the module's values in one short line, such as a list row's (below). |
| `ai_hints` | Optional: hints for AI agents using the Wizard (below). Always the last field. |

A parameter has an `id` (its key in the parameters the script gets), a
`label`, a `type`, a `default` and, optionally, a `help` line. Types:

- `number`, with an optional `unit`, `min` and `max`;
- `net`, a Verilog name, such as the module's name;
- `choice`, one of its `choices`, each a `value`, a `label` and an
  optional `help`; the value, what the code's marks hold, is the label
  itself where the label is a short name, such as a cell's
  (`SB_PLL40_CORE`), so the marks say what the form says;
- `text`, any line of text; `boolean`, on or off.

A parameter that only some of the Wizard's families need, such as the
iCE40's PLL cell, has a `families` list. On a board of another family,
the engine leaves it out of the form and the script doesn't get it, so
the script treats a missing value as its default.

A parameter that only some values of a choice need has `shown_when`:
each key names a choice parameter listed before it, with the values it's
shown for, such as `{"simulation": ["exact"]}`. Hosts hide the parameter
otherwise, and the engine leaves its value out of what the script gets
and of the code's marks, so the script uses a value of its own.

A form with many parameters may have them in groups: `group` is the
group's name for people, a word or two, such as the Multiplier's "Number A"
and "Handshake" (the user's request, 2026-12-30). A group's parameters come
one after the other, after those with none, and Logix IDE shows the name
above the first one in the form. Other hosts may not, so each label makes
sense without it ("A width", not "Width"). Group a longer form's fields where
they have clear parts of their own; a clock, sizes and what the module does
stay at the top, with no group.

A number that may also be a parameter of the module it makes, such as a
FIFO's width or depth, comes right after its *mode*: a `choice` with
`mode_for`, naming the number, whose choices are, in this order, `hard_coded`
("Hard-coded": the number is built into the module, the default, unless
the number is usually an input, as the Multiplier's A, B and C, where `port` is; the user's name, 2026-12-16, replacing "Fixed"), `optional`
("Optional param": a module parameter, with the number as its default),
`required` ("Required param": a module parameter with no default,
which each instantiation sets) and, only in a Wizard that offers it, `port`
("Port": an input of the module, which the design can change while it runs;
below) and, after it, `random` ("Random": the module makes the number
itself, from noise in the FPGA; the Random Number Wizard's seed, the
user's decision, 2026-12-27). The number has `shown_when`
`{"<mode's id>": ["hard_coded", "optional"]}`, so it's hidden when required,
a port or random,
plus the mode's own `shown_when` when it has one (a mode shown only for
some values of a choice, such as the Clock Divider's divisor, shown when
it divides by a number); `tools/check.py` checks the pairing. Hosts may show the mode as a menu in
the number's row (Logix IDE does), and the base class folds it into the
number's text in the module's values and summary (`WIDTH (8 bits)`,
`WIDTH`, `port`). The engine knows none of the modes. With a parameter, the code is SystemVerilog (a `.sv` file)
and its module name doesn't say its size, since the instantiation sets
it; the script gives the instantiation example values for a required
parameter (and sets them). Those are only an example, so no result or
warning comes from a required parameter's value: the script leaves out
the results and warnings that depend on it (an optional parameter's
results are for its default, "as instantiated"), and keeps those that
don't. `tools/test_wizards.mjs` checks it for every mode.
Use it where a module is often reused with other sizes, such as a FIFO;
not for values that set how the module is built, such as a PLL's.

Offer `port` only for a number that a design may want to change while it
runs, such as the Random Number Wizard's seed (the first to have it; the
user's idea, 2026-12-27), the Counter's modulus, the Clock Divider's divisor
or the DDS's frequency, never for one that sets the hardware's size, such
as a FIFO's depth. The port has the number's ID as its name (`seed`), next
to the parameter's (`SEED`), unless it's in another unit: the DDS's `step`,
since a frequency in Hz would need a multiplier. The module's description
says when it's read, what the values out of its range do, and any formula it
needs. A port as wide as the largest number wanted has a field for its bits,
shown for `port` only (`divisor_bits`). As with a required parameter, no result or warning comes from its
value. A port takes logic that a constant doesn't, so with the other modes
the script leaves that logic out.

A number whose unit depends on other values has `unit_when`, a list of
`{"when": ..., "unit": ...}` tried in order: the first whose `when`
holds gives the unit, and otherwise `unit` does. `when` is shaped like
`shown_when`, but its keys may name any parameter listed before it,
numbers too; a parameter that's hidden or has no value holds for none.
For example, a count can be in bytes when another parameter makes each
item 8 bits, and in words otherwise. No Wizard uses it today: the FIFOs'
depth is always in words, whatever their width.
Hosts show the unit it gives, and the base class uses it in the module's
values and summary.

A number that must be a power of 2, such as a FIFO's depth, has
`"power_of_2": true`, with a power of 2 as its default, `min` and `max`.
Hosts may step through powers of 2: Logix IDE's arrows go from 16 to 32
or 8, and stop at `min` and `max`. The script still checks the value,
since people can type any number (the user's request, 2026-12-17).

A number with usual values has `suggestions`, which hosts offer in a
menu next to its field, in their order; any value can still be typed
(the user's decision, 2026-12-18). It's a list of numbers, or of
objects with `value` and `label` (what to show next to it, such as
`{"value": 1000000, "label": "1 MHz"}`), or `"board_clocks"`, the
board's clocks in MHz, which Logix Engine fills in, each labeled with
its resource's name. Each value is within `min` and `max`, and a power
of 2 for a number with `power_of_2`. Every Wizard's clock (`clock_mhz`,
and the PLL's input) suggests the board's clocks; the UART's baud rate,
the I2C and SPI clocks and the PLL's output suggest their standard
values; RAM and ROM depth suggest powers of 2.

A number whose steps of 1 mean nothing, such as a frequency or a time,
has `"arrows": false`: hosts show no arrows for it, and Up and Down don't
change it (the user's decision, 2026-12-18). Every number with standard
values has it too, so its field works like Logix IDE's debugger baud
rate; RAM and ROM depth keep their arrows, with their suggestions.
Elsewhere arrows step through valid values only, and stay at `min` or
`max` once there (the user's rule, 2026-12-18).

After `module_name`, always the first (the user's rule, 2026-12-15), a
field that turns another on or off, or changes what it means, comes
before it in `parameters`, so people fill in the form from the top down
(the user's rule, 2026-12-14). For example, the Clock Divider's Divide
by (Frequency or Number) comes before Clock, Frequency and Number, which it
shows, and the Heartbeat's Style before its Rate, which counts blinks or
beats. The checker enforces it for `shown_when`; for a dependency only
the script knows, the Wizard's author orders the fields.

`summary` says how a module of the Wizard is described in one line, as
Logix IDE's Wizards page lists them: its parts, each a text with
parameters' values as `{id}`, the way people read them (a choice's
label, a number with its unit), joined with ", ". A part whose parameter
has no value, such as the iCE40's PLL cell on another family, is left
out. The PLL Wizard's, `["{input_mhz} → {output_mhz}", "{pll_cell}",
"{simulation}"]`, gives "12 MHz → 48 MHz, SB_PLL40_PAD, Pass through".
Without it, the line has every value but the module's name, each with
its label. A Wizard that needs more than parts has a `summary()` of its own
(The script API, below).

The engine offers a Wizard as unavailable, with a reason the client
shows, when the board's FPGA isn't in `families` or the board lacks a
`requires` type. It checks both without running the script.

### AI hints

A Wizard may end with `ai_hints`, as boards do ([AI hints](model.md#ai-hints)):
short lines, at most 90 characters each, mainly for AI agents that use
the Wizard while they write a design. Logix Engine's `get_wizards` gives
them unchanged. Unlike a board's, a Wizard's hints may say how to use it
and its code, since that's what an agent needs from it: when to choose it
over writing the code by hand, what its results mean, how its code fits
into a design (its nets, files and simulation), and its limits. Still
only what the fields, their `help` lines and the tool docs don't say, and
written as advice to weigh. The PLL Wizard's:

```json
"ai_hints": [
  "Prefer it to a hand-written PLL cell: it keeps within the FPGA's divider and VCO limits.",
  "The output is the nearest frequency the PLL can make: results give it and its error.",
  "If it isn't exact, offer the user the frequencies nearby that are, in better_values.",
  "Clock the logic with <module_name>_clk_out; <module_name>_locked can reset it.",
  "Add text to the Wizards file (edit_wizards_file); paste instantiation where it's used.",
  "For a second PLL in a project, give it another module_name, such as pll_video.",
  "Simulation bypass, the default, runs tests at the input clock; exact, at the output's."
]
```

## Groups

`wizards/groups.json` lists the groups, one level, by what their Wizards
do: Clocks, Memory, I/O, Communication, Registers (counters and shift
registers, in Math before 2026-12-28, which was confusing: the user's
decision), Math and Debug. Each has an ID, a `name` and a one-line
`description`. Clients show only the groups that have a Wizard. A new
group is a change to this file, rarely needed.

## Rules for a Wizard's form and code

Every Wizard follows these rules, so they look and work alike. They come
from the user's review of the PLL and Clock Divider Wizards (the user's
rules, 2026-12-13 and 2026-12-14, generalized to every Wizard at the
user's request); points marked (Claude's) were added to them.

### The form

- The first field is always `module_name` (the user's rule, 2026-12-15;
  the checker enforces it), and a field that turns another on or off, or
  changes what it means, comes before it (wizard.json, above).
- A field that doesn't apply to the values chosen is hidden
  (`shown_when`), not shown greyed out: dividing by a number needs no
  frequency fields.
- Labels are short, a word or two, the way people say them: Input and
  Output, not Input clock and Target clock; Load input, not Preload
  input. The name of a Wizard says what it makes, and clients leave out
  the word Wizard where it goes without saying, such as in a menu of
  Wizards.
- A number that may be a parameter or a port has one name everywhere (the
  user's rule, 2026-12-27): its label (Modulus), its parameter (`MODULUS`)
  and its port (`modulus`), so people find in the code what they saw in
  the form. The label may say more (SCK frequency, `SCK_HZ`), and the
  parameter ends with its unit where it has one. Another name needs a
  really good reason, such as another meaning: the DDS's Frequency is a
  phase step as a port, `step`, not a frequency. The checker enforces it,
  with such exceptions listed there. Names already in people's code stay,
  so it's the label that changes.
- Every choice that changes the code is a field people see, with a
  sensible default: no hidden choice made for them, and never one made
  from a net's name. A default may come from the board (`defaults()`),
  such as the PLL cell that fits the board's clock pin.
- Parameters that can't be used leave the code empty, with the error in
  its place: the form keeps its shape.
- An error is plain sentences, each standing on its own, with no colon
  between a problem and its fix: "The iCE40 PLL takes 10 to 133 MHz in,
  and 1 MHz is outside that range. Choose an input between 10 and 133
  MHz."
- Results that matter are values with units; one people should notice,
  such as a frequency other than the one asked for, is emphasized.
- `summary` is short: values and the words that tell them apart, such
  as "12 MHz → 48 MHz, SB_PLL40_PAD, Pass through".

### The code

- A Wizard makes a module of its own, named by `module_name` (its file
  `<module_name>.v`, or `<module_name>.sv` for code that needs
  SystemVerilog, such as the Clock Divider's DIVISOR, a parameter with no
  default that each instantiation must set), with its instantiation:
  never lines to paste into the user's module. So a project can have several, and its marks
  enclose code no one edits.
- Its comments are for beginners as well as experts: Open Logix is
  meant for students, makers and beginners too. The module's first
  lines say what it does; each port has a short comment (its frequency,
  what 1 means: "1 for a cycle every 12000 cycles"); and each register
  says what it holds or counts, and when and why it changes, including
  a Verilog idiom a beginner may not know.
- Comments say what the code doesn't show: never a cell's name, its
  parameters' values or which ports are unused, and never where the
  module goes in the user's design (no "Paste into…" or "Use clk_pll
  for…": the instantiation, the `help` lines and the AI hints say that).
- Above the module, after the lines that say what it does, a short
  comment says how to use it and what its users should know: special
  cases that are unclear, such as what a full FIFO does when it's written
  and read in the same cycle, and anything else they should know (the
  user's rule, 2026-12-15). Such as when an output is 1 and for how long,
  which input wins when two act in the same cycle, what the smallest and
  largest values do, and what the module can't do; a few lines, in the
  module's own words (its ports and parameters), only what its code and
  port comments don't make plain (Claude's).
- That description is short lines, never a paragraph wrapped to fit
  (the user's rule, 2026-12-15): its first line says what the module is
  and does, and each line after it is one point, led by `// - `, so no
  sentence runs on to the next line and no word is left alone on one. A
  point too long for 80 columns is reworded or split into two points,
  with room for the longest value the form allows. Scripts write it with
  `describe(first, points)`, which never wraps, and the tests check the
  layout (Claude's).
  ```verilog
  // Clock divider: tick is 1 for one clk cycle out of every DIVISOR.
  // - Slower logic stays on clk and does its work only when tick is 1.
  // - The rest of the logic, such as reset, runs on every clk cycle.
  ```
- Comments are neutral about the board: the code works on any board of
  the families it's made for, so they name frequencies and counts, not
  the board.
- Clear code over dense code, when it costs nothing in the hardware:
  an indented `if`/`else` rather than a long chain of `? :`. A short
  `? :` that picks one of two values stays.
- An output that drives the user's logic comes straight from a register
  (a flip-flop), with no logic after it, preferably as an `output reg`,
  where that costs at most a cycle the code makes up for. The user's
  logic then gets the whole clock cycle, a better timing margin than
  after the Wizard's own logic: the Clock Divider's tick is set a cycle
  early, and the Reset Generator's reset is a register too. The
  register starts at 0, as every register does, and is never set to 1
  asynchronously: ECP5 and Gowin can't build a flip-flop that starts at
  0 and has an asynchronous set (Claude's). A register inverted
  counts as straight from a register, since the inverter joins the
  user's first logic in the same LUT: an output that rests at 1, such
  as the UART's `tx_ready`, is a register that rests at 0 inverted
  (`assign tx_ready = !tx_busy;`), as the zero rule makes it (Claude's).
- A library cell is instantiated with every port, an unused one as
  `.PORT()`, and only the parameters whose values differ from the
  cell's defaults.
- Numbers are written in decimal with their exact width (`14'd11998`,
  `{W{1'b0}}`); binary or hex only for a bit pattern.
- The module and its instantiation are laid out so that a frontend's
  viewer shows them with no horizontal scroll bar (the user's rule,
  2026-12-15; Logix IDE's View shows 80 columns): lines are at most 80
  characters, indentation included, and a long comment is broken where
  it reads well, not left for an editor to wrap (the tests check every
  line of both). Only a long name given in the form, such as a
  module's, may push a line of code past it.
- The code is laid out as Logix IDE's Format (Verible) would, so
  formatting it changes nothing (Editing a Wizard's code again, below);
  nothing tests the layout against Verible.
- No warnings anywhere: lint (Verilator and Verible), builds, tests and
  simulation, for every value the form allows (such as no `count >= 0`,
  always true for an unsigned count, and a `timescale` where simulation
  code needs one).
- Code that differs between a build and a simulation uses
  `` `ifdef SYNTHESIZE ``, which Logix Engine defines in builds (and in
  lint, unless asked not to) and never in testbenches, and a comment about
  the simulation code goes inside its branch.
- Generated code follows Open Logix's rules for HDL code: every register
  starts at 0, and no x in a simulation. A design that needs no reset ties
  a module's reset input to 0, as the instantiation does (below).
- A module's clock is `clk` (`write_clk` and `read_clk` with two), and
  every module with a clock and registers has a `reset` input (the user's
  rule, 2026-12-15), active high and synchronous (one per clock domain,
  such as `write_reset`), always there, never a field: while it's 1, the
  module stops and its registers go back to the values they start with,
  so its outputs are as at power-up. What reset leaves as it was (a
  memory, the last data read) is in an `always` block of its own, and its
  port's comment says what reset does (such as "1: stop, back to its
  start"). The Reset Generator, the reset's source, is the exception:
  it has no reset input, only its output, `reset`, a reset when the FPGA
  starts (the user's decision, 2026-12-16; it had an optional `reset_in`
  before). Memories alone (the RAM and ROM Wizards) have none, since a
  reset can't clear them, and the PLL has no `clk`: its lock follows the
  hardware's. The Wizards' tests check it (`tools/test_wizards.mjs`).
  (The details are Claude's.)
- The instantiation connects `clk` to `clk`, and every other port to a
  wire named `<module>_<port>`, declared above it; a reset's wire is tied
  to 0, with a comment. The form asks for no net names: people rename the
  wires where they paste the instantiation. (Claude's.)
- A module's ports are in groups when it has two clear sides, such as the
  user's design and an SD card, or a write side and a read side: clients
  draw the groups as sections of the module's symbol, with a line and the
  group's name at its top (the user's decision, 2026-12-28). A group starts
  with a comment line of its own in the port list, holding only its name,
  which `Wizard.ports()` writes for a text in its list:
  ```verilog
      input  wire        clk,     // 27 MHz
      input  wire        reset,   // 1: stop, start again
      // Your design
      input  wire        read,    // 1: read block, if ready
      ...
      // SD card
      output wire        cs_n,    // The card's CS (DAT3)
  ```
  The instantiation has the same names among its connections, which
  `Wizard.wiring()` writes, but not among the wires above them (the user's
  decision, 2026-12-28).
  The clock and reset come first, with no name, unless each side has its
  own. A name is a word or two: the side by the name of what it connects
  to (SD card, I2C bus), and "Your design" for the user's. A group has at
  least two ports, a module at least two groups, and a small module, such
  as a counter, has none (the tests check the counts). A port keeps its
  place when groups are added: moving one changes the code, and so marks
  the modules people have as outdated, while a comment doesn't. (The
  details are Claude's.)
- Generic and specific modules: where it makes sense, a Wizard offers
  both, a generic module whose values are set where it's instantiated
  (Verilog parameters, such as the Clock Divider's DIVISOR), so one
  module serves several uses, and a specific module, whose values are in
  its code; a specific module's name says its values, such as
  `clock_divider_1khz` (the user's rule, 2026-12-15), though not a value
  people may change later to tune it, such as the PWM and RGB LED
  Wizards' Dimming (the user's decision, 2026-12-15). A generic module
  keeps the Wizard's plain name (`clock_divider`). The Wizard suggests
  the name from the values (`run`'s `module_name`, below), and a host's
  Module name field follows it until people type a name of their own. A
  generic module's required parameters have no default, so each
  instantiation sets them (SystemVerilog, an `.sv` file), an optional
  one's default is the form's number, and its instantiation shows
  example values. A value that changes the module's ports, such as how
  many channels it has or whether it has an enable input, stays a field.
  (Claude's.)

### Changing a Wizard

- A change that changes the code made for the same values reaches people
  as an update they choose (Updating a Wizard's code, below), so make one
  only for a reason worth it, and check every variant of the form: the
  code with comments stripped is the same as before where it should be,
  a simulation of the old and new modules matches, and Verible, both
  Verilator lint runs (`--lint-only --timing` and `-Wall`) and a yosys
  build print nothing. (Claude's.)
- Its tests check the key lines and comments of the code (`contains`),
  not the whole text. (Claude's.)

## The script API (api 2)

Logix Engine runs a Wizard in a sandbox (QuickJS): `wizards/base.js`, then
the Wizard's script, both plain JavaScript (ES2020), with no files or
network, and a time limit. The output depends only on the inputs: no time
or random numbers. The script defines `wizard`, an object of a class of its
own that extends `Wizard`, the class in `base.js`:

```js
class RandomWizard extends Wizard {
  run(parameters, context) {
    ...
    return { text: Wizard.verible(lines), file: "random.sv" };
  }
}

var wizard = new RandomWizard();
```

- **The interface is Logix Engine's**: the five methods below, which it
  calls on `wizard`. Every one must be there, or the Wizard fails with the
  reason; the engine doesn't look at the class.
- **The base class is Logix Catalog's**: it has all five, so a Wizard writes
  `run()` and only the others it needs differently. Its static methods are
  helpers, such as `Wizard.ports()` and `Wizard.describe()` (which writes the
  module's comment), and below the class are functions that a few Wizards
  share, such as the memories'.
- **One level only**: Wizards extend `Wizard`, never one another, so a change
  to one never changes another. What a few share is a function in `base.js`.
- **The form stays data**, in `wizard.json`, so hosts and tests read it
  without running a script.
- A script defines no name that `base.js` has: it would replace it for
  `base.js` too (`tools/test_wizards.mjs` checks it).
- A change to `base.js` can change every Wizard's code: compare what they all
  make before and after it. (Claude's.)

The methods:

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
| `better_values` | Optional: other values for a parameter that would do better, for people to pick from, a list of `{parameter, label, values, unit}`, such as `{"parameter": "output_mhz", "label": "Exact nearby", "values": [48, 49.5, 50.25, 51], "unit": "MHz"}` when the PLL can't make 50 MHz. `parameter` is the parameter's ID. Each value must fit it and have no better values of its own. Leave it out when there's nothing better to offer. |
| `timing` | Optional: how the module's signals follow each other, for people, as a table: a list of rows `{signal, values}`, such as `{"signal": "valid", "values": ["1", "1", "0"]}`, with one text per clock cycle, as many in each row: `0` or `1` for a bit, a short mark such as `#1` for the first number or its result, or an empty text where the value doesn't matter. Hosts number the cycles and mark the cells other than empty and `0`. A module that takes many cycles may skip some: a column of `…`, and a first row named `clock` with the cycles' numbers, which hosts show in place of their own (such as the Reset Generator; `Wizard.longTiming(cycles, rows)` makes it). For modules whose use shows in a few columns, such as the Multiplier, the FIFO and the RAM; leave it out for others, such as the SD Card. `Wizard.timing(rows)` makes it from a list of `[signal, values]`. A module with parts that work on their own, such as the UART's Send and Receive, may have a table for each: its rows have a `group`, the part's name, one group after the other, each with cycles of its own (`Wizard.timingGroup(name, rows)`). |
| `warnings` | Optional: lines the user should read, such as a clock divided by an odd number. |
| `module_name` | Optional: the module name the Wizard suggests for these values, such as `clock_divider_1khz` (Generic and specific modules, above). A host's Module name field follows it until people type a name of their own. |

- `describe(parameters, definition)`: a module's values as people read them,
  from the values its code was made with (its marks), and all of them in one
  short line, such as for Logix IDE's Code Wizards page:
  `{ "values": [{id, label, text}], "summary": "<line>" }`. `definition` is
  the Wizard's `wizard.json`. There's no `context`, since a module is listed
  without a board. The base class makes the values with `values(parameters,
  definition)` (labels, units and modes) and the line with `summary(values,
  definition)` (`wizard.json`'s `summary` parts), so a Wizard usually changes
  one of those, if any.
- `upgrade(parameters, version, context)`: reads values saved by
  an older `version` of the Wizard's parameters (Updating a Wizard's code,
  below) and returns them for the current version, by parameter ID, or
  `{ "error": "<reason>" }` when it can't. Logix Engine calls it only for
  a version older than the Wizard's. The base class's returns them as they
  are.

The engine writes no files: it returns them, and the client decides where
they go. A project can keep all its Wizard modules in one SystemVerilog
file, its Wizards file (Logix IDE's `wizards.sv`), which builds as it is: Logix
Engine's `edit_wizards_file` adds, replaces, deletes and duplicates them
there, and turns them off without deleting them, such as to try two PLLs
(Logix IDE: its Wizards page).
Text and messages are for people, in plain words, and the code follows
the rules above (Rules for a Wizard's form and code).

`context`, the **Wizard context**, tells the script about the board. It
is the same for every Wizard (the values people chose come separately,
as `parameters`), one JSON object whose schema Logix Engine owns,
[logix-wizard-context-v1.json](https://www.openlogix.org/schemas/logix-wizard-context-v1.json),
which `$schema` names:

```json
{
  "$schema": "https://www.openlogix.org/schemas/logix-wizard-context-v1.json",
  "board": {
    "id": "icesugar-1-5",
    "name": "iCESugar v1.5",
    "fpga_id": "ice40up5k-sg48",
    "variant": {},
    "resources": {"clk": {"type": "clock", "pin": "35", "mhz": 12}, "...": {}}
  },
  "fpga": {
    "id": "ice40up5k-sg48", "family": "ice40", "toolchain": "ice40",
    "part_number": "iCE40UP5K-SG48", "nextpnr_device": "up5k", "...": "..."
  },
  "fpga_pins": [{"pin": "35", "function": "GBIN/PLL_PAD"}, {"pin": "2"}, "..."]
}
```

- `board`: the board the Wizard runs for, a catalog board or a custom one
  (then with `"custom": true`), as its board file has it, in the variant
  chosen: its `id`, `name`, `fpga_id`, `variant`, `requires`, `resources`
  (by name, in the board's order) and `ai_hints`.
- `fpga`: its FPGA's entry from `fpgas/`, with its `id`, its `family`,
  the `toolchain` Logix Engine builds it with and its `label`.
- `fpga_pins`: the FPGA's package pins, as Logix Engine's `get_fpga_pins`
  gives them, from the FPGA's database: each pin's name and, when the
  database says, its `function` (for iCE40, `GBIN` for a global buffer
  input and `PLL_PAD` for the PLL's input pin, joined by `/`; no pin has
  `PLL_PAD` in a package that can't use the PLL, such as the HX1K's VQ100
  and the LP1K's CM36, where the PLL Wizard is unavailable). The PLL
  Wizard's `defaults()` starts its PLL cell on `SB_PLL40_PAD` (the PLL
  takes its input from its own pin) when the board's clock (the one the
  form starts with) is on a pin whose function has `PLL_PAD`, and on
  `SB_PLL40_CORE` (from the clock network) otherwise: each builds only for
  its kind of pin. It follows the board's wiring, never the input's
  name, and people can choose the other one, for a design whose clock
  comes in another way.

Version 1 only gains fields, so scripts ignore those they don't know, and
treat a field added after version 1's first release as optional. A change
that would break scripts gets version 2: a Wizard says the version it
needs in `context`, and an engine that doesn't give it shows the Wizard
unavailable ("needs a newer Logix Engine").

## Editing a Wizard's code again

Logix Engine puts what a Wizard makes (`text`) between two marker lines,
and writes the values it was made with between them, so the code can be
opened in its Wizard again, filled in as it was, and made again in place
(Logix IDE: **Edit** on its Code Wizards page). A script doesn't write
the markers or say which Wizard made the code: the engine does.

```verilog
// ---- Begin Open Logix Wizard ----
// To change this code, open it in its Wizard again, with the values below.
// {
//   "wizard": "pll",
//   "version": 4,
//   "parameters": {
//     "module_name": "pll",
//     "input_mhz": 12,
//     "output_mhz": 48,
//     ...
//   }
// }
// PLL: 12 MHz in, 48 MHz wanted, 48 MHz out.
// ...
// ---- End Open Logix Wizard (#3f9a) ----
```

`wizard` is the Wizard's ID (its folder's name) and `version` its
`wizard.json`'s `version`; `parameters` has every value, defaults
included, in the form's order. The end line has a short checksum of the
code after the values, so a client can tell code changed by hand and warn
before replacing it. The marker lines are the same for every Wizard (`wizard`
names it), and are found by their words alone, whatever their dashes, spaces
and capitals. Logix Engine's tool API (`find_wizard_code`) owns
the format.

Lay out the code the way Logix IDE's Format (Verible's default style)
would, so formatting it changes nothing: two spaces for a module's items,
none more under `` `ifdef ``, and names aligned as Verible aligns them.
It's only for looks: the checksum ignores spaces and comments, so code
formatted later is still the Wizard's own.

A Wizard's `version` goes up by one when a parameter is renamed or
dropped or its values change meaning, never for a new parameter (code made before it
gets its default). An ID is never reused for another Wizard.

## Updating a Wizard's code

A Wizard can be improved (a fix, or better code) in a newer Logix Catalog,
and code it made before stays as it was in people's projects: nothing
makes it again by itself, not even a build. Logix Engine's
`update_wizard_code` makes each block again with the Wizard the catalog has
now and the block's own values, and tells which blocks' code would change
(compared as the checksum compares code), so a client can offer to update
them (Logix IDE: its Wizards page, Update available, Update and Update
all). Code is made again only when the user asks.

So a change to a script that changes its code for the same values, even
a fix, reaches people as an update they choose. Change the code only for
a reason worth an update, and keep everything else the same: spacing and
comments don't count, but a reordered port or a renamed wire does.

When the code was made by an older `version` of the parameters, the
script reads the old values in an `upgrade()` of its own (above). Without
one, the values are kept as they are. Either way, values of parameters the Wizard no
longer has are left out, and parameters without a value get their defaults
for the board. For example, a Wizard whose `clock_khz` became `clock_mhz` in
version 2:

```js
  upgrade(p, version, context) {
    if (version < 2) {
      p.clock_mhz = p.clock_khz / 1000;
    }
    return p;
  }
```

## Tests

Every script has tests in `tests.json`, which `tools/test_wizards.mjs`
runs in Node.js the way the engine runs the script (`scripts/test.sh` and
CI run it). A test names a board, and may give the FPGA pins
(`fpga_pins`, since the test doesn't read the FPGA's database), another
FPGA (`fpga`, its ID) and other resources (`resources`) in place of the
board's; then the parameters it sets, and what it expects: results (and which are
emphasized), better values (by parameter, `{}` for none), timing (each row's values as one text, `-` for an empty one), text the output contains or lacks, the file name, the summary, an error or the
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

Logix Engine's own tests then build the PLL Wizard's code with the real
tools, on a board of each family it names (GW5A on a custom board, since
the catalog has no GW5A board yet).

### Hardware tests

`tools/hardware_test.py` checks every Wizard's code on a real board, the
iCESugar v1.5 unless `--board` names another. The tests take the board's
family, clock and pins from its catalog entry (`get_catalog`) and write
the pin file in the family's format. For each Wizard, it makes a module
with `run_wizard`, wraps it in a small test design with a debug file, makes
a debug build, programs the board, then drives and reads the module's nets
with the debugger and checks what they do (`tools/hardware_tests.py` has
the tests). Where the debugger is too slow, the test design measures the
module itself, with small counters that the debugger then reads. A few
tests make a normal build instead, since most designs are built without
the debugger: `pll_normal` checks the PLL's code that way, its design
sending a count of `clk_out`'s cycles over the board's UART, which the
test reads and times. It goes through Logix Engine, like any client, so it
tests the engine and the catalog together.

CI has no board, so it's run by hand, before a release that changes
Wizards. It needs Python 3, the board plugged in, Logix Engine and its
sample client, `logix_engine.py` (from Logix Engine's `docs/scripts`, next
to the test or given with `--client`). To test a clone of this repo, point
`LOGIX_DEV_CATALOG_FOLDER` at it:

```
LOGIX_DEV_CATALOG_FOLDER=/path/to/logix-catalog \
  python3 tools/hardware_test.py --engine /path/to/logix-engine \
  --engine-folder ~/.logix/scripts/engine-data --work /path/to/scratch \
  [--board icesugar-pro] [--memory ram] [test ...]
```

It prints a line per Wizard, `PASS`, `FAIL` with what differed, `ERROR`,
or `SKIP` for a Wizard the board can't use (`get_wizards`) or a test whose
pins the board doesn't list (such as an RGB LED), and ends with the count.
Name tests to run only those (`spi_flash pwm`). `sd_card`
needs a card in the board's slot: it writes one block, 100 MB into the card,
and puts back what was in it, so use a card you can lose. The DDR I/O
Wizard's tests (`ddr_output`, `ddr_input`, `ddr_loop`) use one pin that the
FPGA drives and reads back, except on the iCESugar v1.5, which needs a wire
between pins 1 and 7 of its PMOD2. `--memory` picks the
board's variant by its memory (`ram` or `flash`), as `board_variant` does;
without it, the board's first variant is used. A new Wizard gets a test
there too. On ECP5, the PLL's test needs Logix Engine 2026.12.17 or later:
earlier debug builds dropped the PLL's loop filter attributes, so it never
locked. On Xilinx, the I2C test needs Logix Engine 2026.12.17 or later:
earlier builds didn't flatten the design, and nextpnr-xilinx couldn't place
the I2C module's open-drain buffers.
