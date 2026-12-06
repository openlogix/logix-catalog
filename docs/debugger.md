# Boards and the debugger

What a board's file needs so that Logix Engine's in-design debugger works
on the board with nothing for users to type, and how to check it. For
contributors adding or fixing a board; the debugger itself is described in
Logix Engine's [debugger docs](https://www.openlogix.org/logix-engine/debugger/),
whose Boards section lists where each of the supported boards stands.

The debugger adds a small block to the user's design that talks to the
computer over a UART: Logix IDE's **Debug** button, AI agents and scripts
all use it the same way. It needs two things from the board: a clock of
known frequency and a UART to the computer. Neither is required from the
catalog: a user can give the clock's frequency and wire a USB serial
adapter to two free pins. The catalog saves them that.

## What a board needs

- **A clock**, a `clock` resource with its `pin` and `mhz`. The debugger
  takes the frequency from it to time its UART, which needs it within
  about 2%. An oscillator on the board is fine; the FPGA's own internal
  oscillator isn't (the iCE40 UltraPlus's is off by up to 20%), so don't
  list one as the board's clock.
- **A `uart` resource, the board's first**, wired to the board's own USB
  serial bridge: the serial port a computer sees over the board's USB
  cable. Its name is the board's or the manual's, like every resource's
  ([board model](model.md), Names). A debug file without a UART of its own
  (`uplink = { kind = "uart" }`) uses the board's first `uart`, and Logix
  IDE's Debug and Serial Monitor choose it by default, writing its name
  into the debug file. Its fields:
    - `tx` and `rx`: the FPGA's pins, with `tx` the FPGA's output (the
      bridge's input).
    - `usb_interface` when the bridge's chip has several serial ports, such
      as `1` for an FTDI FT2232H's second channel, whose first programs the
      board. With it, Logix Engine finds the right port by itself (see the
      [board model](model.md), Resources).
    - `io_standard` on families that need one (all but iCE40), such as
      `LVCMOS33`.
    - `source`, as for every fact: the schematic, or the maker's pin files
      or UART example.
    - `user_notes` saying, for people, which of the computer's serial ports
      it is when there are several.
- **`ai_hints` when the bridge is slow.** The debugger runs at 115200 baud
  by default. A bridge that can't, such as the Tang Nano 9K's BL702 on
  macOS (9600 only), still works at its own rate, more slowly: the
  resource's `ai_hints` say which rate to use, so AI agents set it in the
  debug file.

A board whose USB serial port reaches only a processor, not the FPGA's
logic (such as the Zynq-7000 boards' serial port, wired to the Zynq's
processor side), or that has no USB serial bridge at all, gets no `uart`
for it: its users debug with an adapter on a PMOD or a header. A UART on a
header with no USB chip may still be a resource, listed after the bridge's
UART, so the debugger doesn't pick it by default.

## Finding the bridge's pins

- **The schematic**: follow the bridge chip's TX and RX to the FPGA's
  balls. Mind the direction: the bridge's TX is the FPGA's `rx`.
- **The maker's files**: pin constraint files (`.pcf`, `.lpf`, `.cst`,
  `.xdc`) often name the UART pins, and a maker's UART example shows which
  way they go.
- **Other projects' board files** (LiteX, Amaranth), as a hint to check
  against the schematic, with their `source` kind.
- **The USB IDs** tell how many serial ports the chip has: an FT2232H has
  two (the second is usually the FPGA's), an FT232H only one (it programs
  the board, so there's no bridge to the FPGA).

## Trying it on a board

Run Logix IDE on your local clone (step 4 of
[Adding or fixing a board](index.md#adding-or-fixing-a-board)), with the
board connected:

```sh
# In a logix-ide clone:
scripts/run.sh --catalog-repo-dir /path/to/logix-catalog
```

1. Choose the board, open a design for it (such as its **blinky**
   example) and click **Debug**. Debugger settings should show the
   board's clock and frequency, and **Resource: uart** with its pins.
2. Choose a few nets to **Watch**, such as a counter, and one to
   **Drive**, then click **Debug**. The Debugger window should show the
   watched nets changing, and the board should follow the driven one.
3. With a slow bridge, set the rate the `ai_hints` give as the **Baud
   rate** in Debugger settings, and try again.

When it works, say so in the pull request, and the resource's `source` can
be `hardware`.
