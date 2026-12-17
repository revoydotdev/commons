# Scrub gate

Zero-dependency Node 20+ ESM CLI that scans a tree for forbidden regex patterns
in both relative filenames and text file contents.

## Usage

```sh
npm run scrub:check            # working tree, public pattern set
npm run scrub:history          # every commit on every ref, public pattern set
node tools/scrub-gate/scan.mjs [target] [--history] [--patterns <file>] [--redact]
node tools/scrub-gate/scan.mjs --self-test
```

- `target` defaults to `.`.
- `public-patterns.txt` ships with the repo and is **always** applied: private
  IP ranges, private-key headers, common token shapes, secret-looking `.env`
  assignments, passwords in URLs, and committed `.env`/key files by name.
- A private set is applied **in addition** when `--patterns <file>`,
  `SCRUB_FORBIDDEN_FILE` (a file) or `SCRUB_FORBIDDEN_PATTERNS` (the text) is
  set. The tool prints which sets ran. Do not commit private patterns.
- `--redact` (automatic under `GITHUB_ACTIONS`) prints `private-pattern-N`
  instead of the private pattern text, so CI logs do not leak the list.

## Allowlist

`allowlist.txt` holds reviewed exceptions to the public set, one per line:
`<glob> | <reason>`. The reason is mandatory. It is path-based, so intentional
examples (`.env.example`, fixtures that plant tokens) are named individually;
there is no blanket skip. Allowlisted paths are still checked against the
private set. Entries that match nothing are reported as warnings. Fix a false
positive by allowlisting the file with a reason, not by weakening a pattern.

## History mode

`--history` runs `git log --all` and checks every commit message, author and
committer name and email, and every file name ever committed (including files
since deleted and other branches). It reports `history:<sha>:<field>: <pattern>`.
File contents of past commits are not scanned here; gitleaks covers that in CI.

## Pattern file format

One JavaScript regular expression per line. Blank lines and lines starting with
`#` (after optional leading whitespace) are ignored. Prefix a line with
`name:` to match file paths only.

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
