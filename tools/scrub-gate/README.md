# Scrub gate

Zero-dependency Node 20+ ESM CLI that scans a tree for forbidden regex patterns
in both relative filenames and text file contents.

## Usage

```sh
node tools/scrub-gate/scan.mjs [target] --patterns <file>
SCRUB_FORBIDDEN_FILE=<file> node tools/scrub-gate/scan.mjs [target]
node tools/scrub-gate/scan.mjs --self-test
```

- `target` defaults to `.`.
- Patterns come from `--patterns <file>` or `SCRUB_FORBIDDEN_FILE`.
- Do not commit real forbidden patterns; inject them from a secret or environment file.

## Pattern file format

One JavaScript regular expression per line. Blank lines and lines starting with
`#` (after optional leading whitespace) are ignored.

```text
# synthetic example
SYNTHETIC_FORBIDDEN_[A-Z]+
```

Invalid patterns exit with status `2`.

## Behavior

- Walks all files under the target, skipping `.git`, `node_modules`, and
  `.staging-input` directories.
- Checks relative paths (posix separators) and file contents.
- Binary files containing a null byte skip content checks; their filenames are
  still checked.
- Prints each violation as `file:line: pattern`; filename matches use line `0`.
- Exit codes: `0` clean, `1` violations found, `2` usage or runtime error.

## Self-test

```sh
node tools/scrub-gate/scan.mjs --self-test
```

Creates a temporary directory with a planted synthetic token, runs the CLI
against it, and confirms the violation exits `1` while a clean directory exits
`0`.

## Tests

```sh
node --test tools/scrub-gate/scan.test.mjs
```
