# Logix Catalog Docs

These are Logix Catalog's docs; the data and code are on
[GitHub](https://github.com/openlogix/logix-catalog). To see what's in it,
start with the [supported boards](boards.md) and the
[supported FPGAs](fpgas.md).

**Every FPGA board, described once.**

Logix Catalog is the open catalog of FPGA boards behind every Open Logix tool:
each board's FPGA, how to program it, and what its pins are wired to, from
clocks and LEDs to PMOD headers. It's one readable JSON file per board.
[Logix Engine](https://www.openlogix.org/engine/) downloads it and serves
it to every tool, yours included.

## Documentation

| Page | What it covers |
| --- | --- |
| [Supported boards](boards.md) | Every board in the catalog, by FPGA family: its FPGA, how it's programmed and what's on it |
| [Supported FPGAs](fpgas.md) | Every FPGA Logix Engine builds for, by family, and the boards that use each |
| [Board model](model.md) | How a board is described: its file, variants, resources, requirements and AI hints |
| [Boards and the debugger](debugger.md) | What a board's file needs so Logix Engine's debugger works on the board |
| [Wizards](wizards.md) | Code Wizards, which make modules for designs from what you choose: how one is written |
| [Examples and boards](examples.md) | The examples each board has |
| [Design](design.md) | Why the catalog is shaped this way, how it grows, and how Logix Engine uses it |

## What's in the catalog

- [`boards/`](https://github.com/openlogix/logix-catalog/tree/main/boards): one file per board, `boards/<id>.json`.
- [`fpgas/`](https://github.com/openlogix/logix-catalog/tree/main/fpgas): every FPGA the toolchain supports, by ID, one file per FPGA family.
- [`wizards/`](https://github.com/openlogix/logix-catalog/tree/main/wizards): Code Wizards, one folder each.
- [`schemas/`](https://github.com/openlogix/logix-catalog/tree/main/schemas): the JSON Schemas, also served at `www.openlogix.org/schemas/`.

## Using the data

> [!IMPORTANT]
> **Use it through Logix Engine.** The intended way for tools, scripts and AI agents to read Logix Catalog is [Logix Engine](https://www.openlogix.org/engine/)'s API (`get_catalog`), which downloads the catalog and serves it. The data is free to use and copy under MIT or Apache 2.0, but reading the files directly is at your own risk: their layout may change between releases.

The board file format stays stable for writing boards: your own boards and contributions.

## Adding or fixing a board

1. Copy a similar board's file to `boards/<new-id>.json`, or edit the
   board's file.
2. Fill in what you know; leave out what you don't. Say where a fact comes
   from with `source` (see the [board model](model.md)). A board with a USB
   serial bridge to the FPGA should have its `uart` resource, which the
   Serial Monitor and Logix Engine's debugger use (see
   [Boards and the debugger](debugger.md)).
3. Run `scripts/test.sh` (Python 3). It checks every board and formats
   files the canonical way with `tools/check.py --fix`.
4. To try the board live before a release, point
   [Logix IDE](https://github.com/openlogix/logix-ide) or
   [Logix Engine](https://github.com/openlogix/logix-engine) directly at this
   local clone:

    ```sh
    # In a logix-ide clone:
    scripts/run.sh --catalog-repo-dir /path/to/logix-catalog

    # Or when running logix-engine directly (MCP, Claude Code or its tests):
    LOGIX_DEV_CATALOG_FOLDER=/path/to/logix-catalog scripts/run-in-claude.sh
    ```

    `scripts/run.sh` in
    [`logix-ide`](https://github.com/openlogix/logix-ide) can also use a
    local Logix Engine, `logix-core` and examples, each from its own clone
    (`--engine-repo-dir`, `--core-repo-dir`, `--examples-local`).

5. Open a [pull request](https://github.com/openlogix/logix-catalog/pulls).
