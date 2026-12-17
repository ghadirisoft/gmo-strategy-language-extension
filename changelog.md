# Changelog

All notable changes to the **GMO Strategy Language** VS Code extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## 🎉 [2.3.1] — 2026-12-13

A multi-fix release that adds the new **`FIELD(11)` `DIFFRS1`** signal-record field across the entire extension surface, closes two pre-existing diagnostic bugs (missing `description` in InputBox prompts, and silent dropping of unrecognized lines by the parser), refreshes the `User-Agent` header to `2.3.1`, and **also fixes the "Extension host did not start in 10 seconds" warning that appeared when launching the extension under the VS Code debugger**. The signal record previously had 11 fields (`FIELD(0)`…`FIELD(10)`); the platform has now added a 12th field at the end — **«تفاضل سطح 1 سطوح محوری»** — and this release makes every layer of the extension aware of it. No existing strategies break: `FIELD(11)` is simply an additional field that strategies may now reference. The debug-startup fix is a pure development-experience improvement — it adds a `.vscode/launch.json` with `stopOnEntry: false`, defers the initial diagnostics scan and the Hub `load()` call past the activation tick, and wraps `activate()` in `try/catch` so any future activation failure surfaces with a full stack trace instead of the silent 10-second timeout. The release also adds a new **`duplicate-source`** diagnostic rule (with a one-click merge Quick Fix) that flags any `BUY(...)` / `SELL(...)` call naming the same source more than once — e.g. `BUY(GREEN:1G,GREEN:1G)` is auto-corrected to `BUY(GREEN:2G)` by summing the values.

### 🐛 Fixed — Unrecognized Lines Now Flagged as `orphan-line` (was silently dropped)

**The bug.** In `parser.js`, the main parse loop ended with the comment `// (خطوط ناشناخته نادیده گرفته می‌شوند)` — *"unknown lines are ignored"*. Concretely, when iterating lines inside `PARAMETERS:`, if a line did not match the regex `^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$`, the parser would `continue` past it without recording anything in `parsed.parameters`, `parsed.rules`, `parsed.headers`, or any other collection. The `diagnostic-provider.js` then iterated only over those parsed collections, so it never saw the orphan line at all and the user got **zero feedback** that anything was wrong.

This is exactly what happened with this user-reported strategy, where a stray `` ` `` was typed at the end of the `PARAMETERS:` block:

```
PARAMETERS:
        SIGNAL     = FIELD(0)
        CONFIDENCE = FIELD(1)
        ...
        DIFFRS1    = FIELD(11)
        `          ← stray backtick, silently ignored previously

RULES:
        SIGNAL = GREEN  -> BUY(1G) IF GMOML = 1 AND CONFIDENCE >= 30 AND CONFIDENCE < 45
END
```

The strategy parsed as if the backtick was not there, ran without complaint, and the user had no way to know they had typed something invalid.

**The fix.** The parser's silent-ignore fallthrough has been replaced with an explicit `orphans` collection:

```js
// parser.js — parseDocument now exposes orphan lines
result.orphans = [];                          // new field
// ...
// (was: // (خطوط ناشناخته نادیده گرفته می‌شوند))
result.orphans.push({ line: i, code: trimmed });
```

The `diagnostic-provider.js` then iterates `parsed.orphans` and emits an Error diagnostic for each one, with code `orphan-line`, message *«خط ناشناخته در استراتژی: . این خط حذف شود یا به فرمت صحیح نوشته شود (داخل PARAMETERS: NAME = expr).»*, and a range covering the full offending line.

A matching Quick Fix was added to `code-action-provider.js` under the new code `orphan-line`: it deletes the entire orphan line (including its trailing newline, or the preceding newline if it's the last line of the document) so the user can clean up the strategy with one click.

### What is now flagged as `orphan-line`

Any line whose `code` part (after stripping `//`, `#`, and `REM` comments) is non-empty AND does not match any of these patterns:

- A header line: `STRATEGY <name>`, `VERSION <value>`, `REVISION <value>`, `DESCRIPTION: <text>`, `PUBLISHER: <text>`, `TOKEN: <64-hex>`.
- A section marker: `PARAMETERS:` or `RULES:`.
- The `END` keyword.
- Inside `PARAMETERS:`: a `NAME = expr` line where `NAME` matches `[A-Za-z_][A-Za-z0-9_]*`.
- Inside `RULES:`: any non-empty line (rules are added unconditionally, so they are never flagged as orphans — malformed rules are caught by the existing `missing-arrow`, `missing-signal`, and `missing-action` checks instead).

So the new check catches, for example:

- Stray punctuation like `` ` ``, `~`, `!`, `@`, `#` is already a comment so it's stripped — but `?`, `$`, `%`, `^`, `&`, `*`, `(`, `)`, `-`, `+`, `=`, `[`, `]`, `{`, `}`, `|`, `\\`, `:`, `;`, `"`, `<`, `>`, `,`, `.`, `/` on a line by themselves.
- Random text outside any section (e.g. `some random text here` between `VERSION` and `PARAMETERS:`).
- A malformed parameter line whose left-hand side starts with a digit (e.g. `1VAR = FIELD(0)` — invalid identifier).
- A malformed parameter line missing the `=` (e.g. `SIGNAL FIELD(0)`).
- A parameter line with empty expression after `=` (e.g. `SIGNAL =`) — note this is distinct from the existing `empty-param-expr` check, which only fires when the parser successfully matches the `NAME =` prefix.

### What is NOT flagged

- Comments (`//`, `#`, `REM` and their inline variants) — stripped before the orphan check.
- Blank / whitespace-only lines — skipped.
- Token-block headers (`REVISION`, `PUBLISHER`, `DESCRIPTION`, `TOKEN`) in `VERSION token` strategies.
- Any valid `NAME = expr` line inside `PARAMETERS:`.
- Any non-empty line inside `RULES:` (covered by the rule-shape checks instead).

### ✨ Added — `FIELD(11)` `DIFFRS1` (تفاضل سطح 1 سطوح محوری)

The new field is registered everywhere `FIELD(n)` is interpreted:

- **`strategy/strategy-fields.js`** — added the field definition:
  ```js
  {
    index: 11,
    name: 'DIFFRS1',
    type: FIELD_TYPES.NUMBER,
    description: 'تفاضل سطح 1 سطوح محوری',
    defaultValue: '0',
    placeholder: 'مثلاً: 0',
  }
  ```
  This is the canonical source that every other module reads, so the Run Strategy prompter, the saved-records manager, the missing-field handling introduced in 2.3.0, and the result panel's input-table renderer all automatically pick up `FIELD(11)` without further changes.
- **`providers/hover-provider.js`** — added `11: 'تفاضل سطح 1 سطوح محوری'` to `FIELD_INDEX_MEANINGS`, and added a new row `| 11 | تفاضل سطح 1 سطوح محوری |` to the FIELD hover tooltip's index table. The header line of that tooltip was updated from "۰ تا ۱۰" to "۰ تا ۱۱".
- **`providers/completion-provider.js`** — added a new entry to `STANDARD_PARAMETERS`:
  ```js
  { name: 'DIFFRS1', expr: 'FIELD(11)', doc: 'تفاضل سطح 1 سطوح محوری' }
  ```
  Added `11: 'تفاضل سطح 1 سطوح محوری'` to the FIELD-index completion items shown inside `FIELD(...)` parentheses, and updated the `FIELD` function item's `doc` from "۰ تا ۱۰" to "۰ تا ۱۱".
- **`providers/code-action-provider.js`** — the **"Add missing standard PARAMETERS"** quick-fix now also emits `DIFFRS1 = FIELD(11)` as the last line of the inserted PARAMETERS block, alongside the existing `PIVOTPOINT = FIELD(10)`.
- **`syntaxes/gmo.tmLanguage.json`** — added `DIFFRS1` to the `variable.other.gmo` regex pattern, so the new field name gets the same syntax-highlighting color as the other field identifiers.
- **`snippets/gmo.json`** — added a new dedicated snippet `Signal Field(DIFFRS1)` (prefix `gmo-signal-field-diffrs1`, body `FIELD(11)`, description «تفاضل سطح 1 سطوح محوری»). Also appended `DIFFRS1 = FIELD(11)` to the **Strategy Template** snippet (`gmo-strategy` prefix) and to the **Signal Record Fields Template** snippet (`gmo-signal-record` prefix), so the two templates now produce a complete 12-field PARAMETERS block out of the box.

### ✨ Added — `duplicate-source` diagnostic + merge Quick Fix

A new diagnostic rule catches the case where a single `BUY(...)` or `SELL(...)` action names the same source more than once. The language semantics intend each source to be named at most once per action, with the value being the amount to trade from that source — naming `GREEN` twice is almost always a typo (the user meant `BLUE` or `RED` for the second entry, or meant to combine them into `GREEN:2G`). Before this release, the only checks covering `BUY/SELL` arguments were structural (`invalid-action-args`) and unit (`missing-g`); neither looked at whether the *same source name* appeared more than once inside a single action call, so this strategy parsed cleanly and was sent to the simulator without any warning:

```
RULES:
  SIGNAL = GREEN  -> BUY(GREEN:1G,GREEN:1G) IF GMOML = 1 AND CONFIDENCE >= 30
```

**The rule.** `duplicate-source` is emitted whenever two or more arguments inside the same `BUY(...)` / `SELL(...)` call share the same source name. The comparison is case-insensitive, so `BUY(green:1G,GREEN:1G)` is also flagged. The diagnostic range covers the **entire action call** (`BUY(GREEN:1G,GREEN:1G)`), so the user immediately sees the full context of the error and the Quick Fix has a clean range to replace.

**The Quick Fix.** A matching Quick Fix is offered under the new code `duplicate-source`: it merges all duplicate occurrences of each source into a single argument whose value is the **sum of the numeric parts** of every duplicate occurrence, suffixed with `G`. For example:

| Input | After Quick Fix |
| --- | --- |
| `BUY(GREEN:1G,GREEN:1G)` | `BUY(GREEN:2G)` |
| `SELL(BLUE:1G,BLUE:1G)` | `SELL(BLUE:2G)` |
| `BUY(GREEN:1G,BLUE:2G,GREEN:3G)` | `BUY(GREEN:4G,BLUE:2G)` |
| `SELL(BLUE:1G,BLUE:1G,BLUE:1G)` | `SELL(BLUE:3G)` |
| `BUY(GREEN:1G,GREEN:1G,BLUE:1G,BLUE:1G)` | `BUY(GREEN:2G,BLUE:2G)` |
| `BUY(GREEN:0.5G,GREEN:0.5G)` | `BUY(GREEN:1G)` |
| `BUY(green:1G,GREEN:1G)` | `BUY(green:2G)` *(casing of first occurrence preserved)* |

The merge also handles edge cases gracefully:

- **Missing-G values** — if one of the duplicates is missing its `G` unit (e.g. `BUY(GREEN:1,GREEN:1G)`), the merge still produces a valid `GREEN:2G`. The `missing-g` diagnostic is no longer emitted for the merged source (it's been subsumed into the merge).
- **Non-numeric values** — if a value has no leading numeric part (e.g. `GREEN:abc`), it contributes `0` to the sum but is still merged into the result.
- **Mixed-with-raw arguments** — arguments without a `source:value` structure (e.g. a stray `5` without a `:`) are preserved in their original position with their raw text, so the existing `invalid-action-args` and `missing-g` checks can still flag them after the merge.
- **Triple+ duplicates** — three or more occurrences of the same source are summed into one (e.g. `BLUE:1G,BLUE:1G,BLUE:1G` → `BLUE:3G`).

The diagnostic message names each duplicate source explicitly:

- Single duplicate: *«BUY: منبع «GREEN» تکرار شده است. هر منبع باید یک‌بار ذکر شود — Quick Fix موارد تکراری را با جمع مقادیر ادغام می‌کند (مثلاً BUY(GREEN:1G,GREEN:1G) → BUY(GREEN:2G)).»*
- Multiple duplicates: *«BUY: منابع تکراری: «GREEN»، «BLUE». هر منبع باید یک‌بار ذکر شود — Quick Fix موارد تکراری را با جمع مقادیر ادغام می‌کند.»*

### What stays the same

- `BUY(GREEN:1G,BLUE:1G)` and `SELL(GREEN:1G,BLUE:1G)` are **correct** and produce no diagnostic — distinct sources are allowed in a single action.
- The existing `invalid-action-args` rule (multiple colons, empty source, empty value) is unchanged and fires independently of `duplicate-source`. If a single argument is malformed (e.g. `GREEN:1G:2G`), the `invalid-action-args` error is emitted for that argument; the `duplicate-source` rule only considers arguments whose source name can be reliably extracted.
- The `missing-g` rule still fires for arguments that are not part of a duplicate group and lack the `G` unit.

### 🛠️ Changed — `User-Agent` Header Refreshed to `2.3.1`

Every outbound HTTPS request issued by the extension now carries an up-to-date `User-Agent: GMO-VSCode-Extension/2.3.1` header, matching the extension version. The header was updated in all four HTTPS call sites:

- `extension.js` — Backtest API requests.
- `strategy/strategy-runner.js` — `httpsGet` and `httpsPost` helpers (Strategy API + parser).
- `hub/hub-client.js` — Hub API requests.

### 🐛 Fixed — Field `description` Now Shown in InputBox Prompts

A pre-existing inconsistency between the two prompt paths inside the Run Strategy flow became very visible once `FIELD(11)` `DIFFRS1` (a NUMBER field) joined the rotation alongside `FIELD(1)` `CONFIDENCE` and `FIELD(10)` `PIVOTPOINT`.

- For **ENUM fields** with ≤ 10 values (`SIGNAL`, `GMOML`, `MARKET`, `FACTOR`, `TRADERS`), the extension uses `vscode.window.showQuickPick` and the option's `placeHolder` was built as `` `FIELD(idx) — name — description` `` — so the `description` was visible.
- For **NUMBER / DATE / TIME / STRING fields** (`CONFIDENCE`, `DATE`, `HDATE`, `TIME`, `PRICE`, `PIVOTPOINT`, `DIFFRS1`), the extension uses `vscode.window.showInputBox`, but the option's `prompt` was built as `` `FIELD(idx) — name` `` — the `description` was dropped on the floor.

As a result, when the user was prompted for `CONFIDENCE`, `PIVOTPOINT`, or `DIFFRS1`, the helpful hint text from `strategy-fields.js` (e.g. *"تفاضل سطح 1 سطوح محوری"*, *"فاصله قیمت از PivotPoint (مثبت=بالاتر، منفی=پایین‌تر)"*, *"درصد اعتماد سیگنال (۰ تا ۱۰۰)"*) was nowhere to be seen, while ENUM fields like `MARKET` and `FACTOR` did show their description. (`PRICE` was technically affected too, but its `placeholder` and `defaultValue` happen to both be `'5000000'`, which masked the issue.)

In 2.3.1, both call sites have been aligned:

- `strategy/strategy-runner.js` — `promptFieldValues` now builds the InputBox `prompt` as `` `FIELD(idx) — name — description` ``.
- `commands/records-commands.js` — `promptFieldValue` (used by the create / edit record commands) now does the same.

So now **every** field — ENUM or not — shows its `description` to the user when prompting for a value, whether via F5 or via the `GMO Records` commands.

### 🧭 Behavior with Saved Records from 2.3.0

Records created under 2.3.0 typically contain only `FIELD(0)`…`FIELD(10)` (no `FIELD(11)`). When such a record is picked from the F5 picker for a strategy that references `DIFFRS1`, the **missing-field handling** introduced in 2.3.0 kicks in automatically: the extension detects that `FIELD(11)` is missing, prompts the user for its value with full type-aware validation, merges it into the run, and then offers the three persistence choices (save as new record / update the existing record / skip). So existing 2.3.0 records continue to work transparently against strategies that use `DIFFRS1`, and the user is gently guided to backfill the new field into their library.

### 🐛 Fixed — "Extension host did not start in 10 seconds" warning during debug

**The symptom.** When opening the extension source in VS Code and pressing **F5** (or any "Run and Debug" launch), the developer would see this warning in the Debug Console / status area:

> ```
> Extension host did not start in 10 seconds, it might be stopped on the first line and needs a debugger to continue.
> ```

This message is **not** an exception thrown by the extension itself — it is a VS Code-internal timeout that fires when the *Extension Development Host* process fails to signal readiness within 10 seconds. The hint at the end of the message ("…it might be stopped on the first line…") is VS Code's generic suggestion that the debugger is paused on entry, awaiting a manual **Continue** (F5).

**Root cause analysis.** Three independent contributing factors were identified in the 2.3.1 source:

1. **No `.vscode/launch.json` existed.** When VS Code debugs an extension without an explicit `launch.json`, it falls back to a default `extensionHost` configuration that, depending on the user's global "Auto Attach" setting (`Smart` / `Always` / `Off`), may break on the first line of the entry script. If the developer does not notice the pause and press F5, the 10-second window elapses and the warning appears. There was no project-local config pinning the desired behavior.

2. **Synchronous initial diagnostics scan inside `activate()`.** `providers/diagnostic-provider.js` ran `vscode.workspace.textDocuments.forEach((d) => { if (d.languageId === 'gmo') updateDiagnostics(d); })` **synchronously inside `registerDiagnosticProvider()`**, which itself is called synchronously from `activate()`. With one large `.gmo` file already open at launch, this iteration blocked the activation tick for as long as `parser.parseDocument(text)` took on every open document. In debug mode the V8 inspector adds overhead, so a normally-instant scan can balloon to multiple seconds and eat into the 10-second budget.

3. **`treeProvider.load()` was started during activation.** Although the call was wrapped with `.catch()` (so it would not block the activation promise), the Promise construction itself, plus the synchronous prelude of `load()` (state changes, EventEmitter firing, synchronous branching on cached state) was starting on the activation tick. Network I/O then ensued. None of this is needed for the activate function to **return**.

4. **No try/catch around the activate body.** If any of the 12 `register*` calls or any of the Hub constructors ever threw, the exception would propagate unhandled. VS Code's Extension Host then logs it to the host console (which is hidden by default in the dev session) and the activation never completes — presenting to the developer as the same "did not start in 10 seconds" message, but with no visible clue about the root cause.

**The fixes applied to 2.3.1.**

1. **New `.vscode/launch.json`** added to the repository with two named configurations:
   - **"Run GMO Strategy Extension (Debug)"** — the standard `extensionHost` launch with `--extensionDevelopmentPath=${workspaceFolder}` and the critical **`"stopOnEntry": false`** setting. This explicitly tells the debugger **not** to pause on the first line of `extension.js`, so the extension host can complete activation without waiting for a manual Continue.
   - **"Extension Tests"** — a sibling configuration that points to a `${workspaceFolder}/test/suite` test runner (same `stopOnEntry: false`).
   Both configurations also set `skipFiles: ["<node_internals>/**"]` so the debugger does not step into Node internals when an exception bubbles up.
   The file is written in **JSONC** (JSON with Comments) — the canonical format for `launch.json` — with a Persian explanation block at the top so the next developer reading it knows why `stopOnEntry: false` is set.

2. **New `.vscodeignore`** added so the new `.vscode/` folder, the `.vscodeignore` itself, `.gitignore`, `.github/`, large banner PNGs, and OS junk files are excluded when `vsce package` builds the `.vsix` for end users. The debug configuration is therefore a **developer-only** artifact and does not bloat the published extension.

3. **`providers/diagnostic-provider.js`** — the initial scan and the configuration-change rescan are now both deferred with `setImmediate(...)`:

   ```js
   // was:  vscode.workspace.textDocuments.forEach((d) => { ... updateDiagnostics(d); });
   setImmediate(() => {
     vscode.workspace.textDocuments.forEach((d) => {
       if (d.languageId === 'gmo') updateDiagnostics(d);
     });
   });
   ```

   `setImmediate` schedules the work on the next iteration of the Node event loop, so the synchronous activation path returns to VS Code immediately, the host reports readiness, and the diagnostics populate a moment later without ever entering the 10-second window. The same change is applied to the `onDidChangeConfiguration` handler that re-runs diagnostics for every open document after a `gmo.diagnostics.*` setting changes.

4. **`extension.js`** — the entire body of `activate(context)` is now wrapped in `try { ... } catch (activateErr) { ... }`. The catch handler:
   - Logs the full stack to the **Debug Console** with `console.error('[GMO] Activation FAILED:', err.stack || err)`.
   - Surfaces a user-visible `vscode.window.showErrorMessage(...)` so the developer gets an in-editor notification naming the failed activation message and pointing them to the debug console.
   This means any future regression in a provider or Hub constructor will be **immediately visible** at activation time, instead of silently manifesting as the "did not start in 10 seconds" warning.

5. **`extension.js`** — the Hub tree provider's initial `treeProvider.load()` is now scheduled via `setImmediate(...)`:

   ```js
   // was:  treeProvider.load().catch((err) => { console.error('[GMO Hub] load error:', err); });
   setImmediate(() => {
     treeProvider.load().catch((err) => { console.error('[GMO Hub] load error:', err); });
   });
   ```

   The `.catch()` chain is preserved so a network failure still logs cleanly; only the *scheduling* of the load is moved past the activation tick.

**Effect.** Activation now returns in milliseconds, not seconds; VS Code's Extension Development Host reports readiness long before the 10-second timeout; and if anything ever does fail during activation, the cause is logged with a full stack trace instead of being swallowed. The "Extension host did not start in 10 seconds" warning should no longer appear when launching the extension under the included `.vscode/launch.json` configuration.

### 📦 Files Changed

| File | Status |
|---|---|
| `strategy/strategy-fields.js` | modified — added `FIELD(11)` `DIFFRS1` definition |
| `providers/hover-provider.js` | modified — added `FIELD(11)` to meanings + tooltip table |
| `providers/completion-provider.js` | modified — added `DIFFRS1` to STANDARD_PARAMETERS + FIELD index meanings + updated `FIELD` doc |
| `providers/code-action-provider.js` | modified — added `DIFFRS1 = FIELD(11)` to "Add missing standard PARAMETERS" block; added Quick Fix for `orphan-line` that deletes the entire offending line | **also** added Quick Fix for `duplicate-source` that merges duplicate sources by summing their numeric values (e.g. `BUY(GREEN:1G,GREEN:1G)` → `BUY(GREEN:2G)`); imports `parseActionArgs` + `mergeActionArgs` from the new shared module `action-args.js`; marked `isPreferred = true` |
| `syntaxes/gmo.tmLanguage.json` | modified — added `DIFFRS1` to `variable.other.gmo` regex |
| `snippets/gmo.json` | modified — added `Signal Field(DIFFRS1)` snippet + appended `DIFFRS1 = FIELD(11)` to strategy template + record template |
| `parser.js` | modified — `parseDocument` now exposes `orphans: Array<{line, code}>` instead of silently dropping unrecognized lines |
| `codes.js` | modified — added `CODE_ORPHAN_LINE = 'orphan-line'`; **also** added `CODE_DUPLICATE_SOURCE = 'duplicate-source'`; **also** expanded the header comment to enumerate all codes by category |
| **`action-args.js`** | **added** — shared utility extracted from `diagnostic-provider.js`. Exports `parseActionArgs(argsText)` (the existing BUY/SELL argument parser, now used by both providers) and the new `mergeActionArgs(parsedArgs)` helper (computes the merged `source:sumG` output and the list of duplicate source names). Kept at the root level alongside `parser.js` and `codes.js` to mirror the existing shared-utility convention. |
| `providers/diagnostic-provider.js` | modified — iterates `parsed.orphans` and emits an Error diagnostic with code `orphan-line` for each; **also** defers the initial diagnostics scan and the `onDidChangeConfiguration` rescan with `setImmediate(...)` so `activate()` returns immediately | **also** adds a new `duplicate-source` Error diagnostic that fires when two or more arguments inside the same `BUY(...)` / `SELL(...)` call share the same source name (case-insensitive); the range covers the entire action call; the local `parseActionArgs` helper was extracted into the new shared module `action-args.js` and is now imported from there; header comment rule numbering updated (rules 18–21) |
| `extension.js` | modified — `User-Agent` header refreshed to `2.3.1`; **also** wraps the entire `activate()` body in `try/catch` with console + `showErrorMessage` error reporting; **also** defers `treeProvider.load()` via `setImmediate(...)` |
| `strategy/strategy-runner.js` | modified — `User-Agent` header refreshed to `2.3.1` (both `httpsGet` and `httpsPost`); InputBox `prompt` now includes `field.description` for non-ENUM fields |
| `hub/hub-client.js` | modified — `User-Agent` header refreshed to `2.3.1` |
| `commands/records-commands.js` | modified — InputBox `prompt` now includes `field.description` for non-ENUM fields (create / edit record commands) |
| `package.json` | modified — version `2.3.1`; the `lint` script now also runs `node -c action-args.js` |
| **`.vscode/launch.json`** | **added** — debug configuration with `stopOnEntry: false` for the Extension Development Host (developer-only, excluded from `.vsix` by `.vscodeignore`) |
| **`.vscodeignore`** | **added** — keeps `.vscode/`, `.github/`, banner PNGs, and OS junk files out of the packaged `.vsix` |
| `readme.md` | modified — the Live Diagnostics bullet now mentions the new `duplicate-source` rule, and the Quick Fixes bullet mentions the merge fix (e.g. `BUY(GREEN:1G,GREEN:1G)` → `BUY(GREEN:2G)`) |
| `CHANGELOG.md` | modified — 2.3.1 entry (consolidated: FIELD(11) + description-in-prompt + orphan-line detection + **debug-startup fix** + **duplicate-source diagnostic + merge Quick Fix**) |

---

## 🎉 [2.3.0] — 2026-12-13

A focused release that adds **saved signal records** to the Run Strategy flow. You can now build a library of hypothetical signal records once and reuse them every time you press F5, instead of re-typing the same `FIELD(n)` values over and over. Three new commands in the Command Palette let you **create**, **edit**, and **delete** records, and the F5 prompt itself gained a choice step that lets you pick between "enter new values" and "use a saved record" with one click. A delete button is also available inline on every record item in the picker.

### ✨ Added — Saved Signal Records Library

The Run Strategy (F5) flow now begins with a QuickPick that asks:

- **ورود مقادیر جدید** — proceed with the existing behavior: prompt for every `FIELD(n)` used in the strategy, one by one, with type-aware validation.
- **استفاده از رکورد ذخیره‌شده** — show every saved record as a QuickPick item. Each item displays its name, total field count, and a one-line summary of the `FIELD(n)` values that the active strategy actually uses (e.g. `SIGNAL=GREEN | CONFIDENCE=75 | PRICE=5000000`). Picking a record runs the strategy against that record's values immediately — no per-field prompts.

When no record has been saved yet, the choice step is skipped and the original flow runs directly, so existing users see no behavior change on first use.

### ✨ Added — Inline Delete Button in the Record Picker

Each record in the F5 picker has a **trash** icon button on the right. Clicking it asks for confirmation, deletes the record, and re-opens the picker with the remaining records so you can continue without losing your place. The picker uses `vscode.window.createQuickPick` so the button event is captured reliably across VS Code versions.

### ✨ Added — Save-After-Run Prompt

When you choose **ورود مقادیر جدید** and the strategy finishes running, the extension asks whether you'd like to save the values you just entered as a new record. If you accept, you give the record a name and it's stored alongside the rest. If you decline, nothing is added — perfect for one-off test runs.

### ✨ Added — Missing-Field Handling for Saved Records

A subtle but important edge case: a saved record may not contain every `FIELD(n)` that a *different* strategy uses. For example, you might build a record against a strategy that uses `SIGNAL`, `CONFIDENCE`, and `PRICE`, then later open a new strategy that also references `FACTOR` — your saved record has no `FACTOR` value. Previously, the extension silently fell back to the field's hardcoded default, which could produce misleading rule-evaluation results.

In 2.3.0, when you choose **استفاده از رکورد ذخیره‌شده** in the F5 picker, the extension now:

1. **Detects missing fields** by comparing the `FIELD(n)` indices actually referenced in the active strategy against the indices stored in the picked record.
2. **If any are missing**, shows an information message listing them (e.g. *"رکورد «test» شامل این فیلدهای استفاده‌شده در استراتژی نیست: FIELD(8) (FACTOR)"*) and then walks you through the same InputBox / QuickPick prompt that the original Run Strategy flow uses, so each missing value is collected with full type-aware validation (number, date, time, enum, free string).
3. **Merges** the freshly entered values into the field-value map used for this run, so the strategy executes against the complete set.
4. **Asks how to persist** the newly entered values, with three options:

   - **«ذخیره به‌عنوان رکورد جدید»** — creates a brand-new record that contains *every* value from the original record plus the newly entered ones. A name input is shown with a suggested default of `<original name> (افزوده‌شده)`. The new record's id and name replace the banner info shown in the result panel, so the run is correctly attributed to the new record.
   - **«بروزرسانی رکورد فعلی»** — overwrites the picked record's `values` map with the merged set (original values + the new ones), keeping its id and name unchanged. Useful when you want the original record to be a permanently complete record going forward.
   - **«بدون ذخیره»** — the run proceeds with the merged values but nothing is persisted; the saved record is left untouched. Good for one-off test scenarios where you don't want to mutate your library.

   In all three cases, the strategy run itself is **not** interrupted — execution continues with the complete set of field values, so the result panel and rule evaluation are accurate.

The merge logic lives in a new `promptPersistMissingValues(context, originalRecord, missingValues)` helper in `strategy/strategy-runner.js`, which is exported alongside the other records helpers so it can be unit-tested in isolation.

### ✨ Added — Three New Commands

Three new commands are registered under the **GMO Records** category and exposed in both the Command Palette and the editor context menu (group `2_records`) for `.gmo` files:

- **`gmo.records.create`** — `GMO: Create Signal Records` — prompts for a name, then walks through every `FIELD(0)`…`FIELD(10)` with the same QuickPick/InputBox UI and validation used by Run Strategy, then saves the record.
- **`gmo.records.edit`** — `GMO: Edit Signal Records` — pick a record, then re-prompt for name and every field with the current values pre-filled as defaults.
- **`gmo.records.delete`** — `GMO: Delete Signal Records` — pick a record, confirm, and delete.

### ✨ Added — Result Panel: Record Banner + Input Field Values Table

The strategy-run result panel gained two new sections:

- A **banner at the top** shows the name of the saved record when the run was executed against one (e.g. `🗄 اجرا با رکورد ذخیره‌شده: سیگنال تستی صعودی قوی`).
- A new **📥 مقادیر ورودی FIELD** table renders every `FIELD(n)` value used in the run — index, name, value, and description — so you can see exactly what was fed into the evaluator, whether the values came from a saved record or from manual entry.

### 🛠️ Changed — Storage Scope

Records are stored in `context.globalState` under the key `gmo.signalRecords.v1` with schema version `1`. This is a **global** scope: records persist across workspaces and projects on the same machine, so a record you build for one strategy is immediately available when you open another `.gmo` file anywhere.

### 🛠️ Changed — Lint Script

The `npm run lint` script now also syntax-checks the four strategy/* files and the new `commands/records-commands.js`, so any future regression in those modules is caught locally before packaging.

### 📦 Files Added / Changed

| File | Status |
|---|---|
| `strategy/strategy-records.js` | **new** — CRUD + storage for saved records |
| `commands/records-commands.js` | **new** — create / edit / delete commands |
| `strategy/strategy-runner.js` | modified — F5 choice prompt, use-saved-record flow, save-after-run prompt, missing-field detection + persist prompt (`promptPersistMissingValues`), result panel banner + input table |
| `extension.js` | modified — registers the three new commands |
| `package.json` | modified — version bump, new commands, activationEvents, editor/context + commandPalette menus, updated lint script |
| `changelog.md` | modified — 2.3.0 entry |
| `readme.md` | modified — Saved Signal Records section |

---

## 🎉 [2.2.0] — 2026-12-07

A focused release that closes three long-standing bugs in strategy execution and ships three user-experience refinements to the **Run Strategy** flow and field tooltips. The `LAST_DATETIME` function now correctly applies its time offset, the time-offset units `M` / `H` / `D` are no longer misdiagnosed as undefined parameters, and the previously stale `User-Agent` header has been refreshed. On top of these fixes, the strategy-run result panel gained a **boolean-evaluation line** that shows exactly which sub-conditions passed or failed, the `FIELD(9)` (TRADERS) QuickPick now labels each option with its sentiment strength, and the hover tooltips for `FIELD(6)`…`FIELD(10)` have been expanded to include their full value meanings.

### 🐛 Fixed — `LAST_DATETIME` Offset Applied on the Client

In 2.1.0 the Strategy API returned the raw timestamp of the last signal for `source`, but the **offset argument** (`34H`, `-12H`, `90M`, `3D`) was ignored. As a result, rules such as `DATETIME < LAST_DATETIME(RED, 36H)` effectively compared the current signal time against the **raw** last-signal time, not against *last signal + 36 hours* — silently producing wrong match results.

In 2.2.0 the offset is now applied locally inside `strategy/strategy-evaluator.js`:

- `evalAst` — when resolving a `LAST_DATETIME` call, the base timestamp returned by the API is added to `parseTimeOffsetToMs(argValues[1])` before being returned. Negative offsets (e.g. `-12H`) correctly subtract from the base time.
- `astToDisplayString` — the displayed value of `LAST_DATETIME(...)` now also reflects the offset, so the rule-evaluation panel no longer shows the raw server timestamp next to a comparison that actually used the shifted one.
- The `parseTimeOffsetToMs` helper handles the full GMO offset grammar: `<number><unit>` where unit is `M` (minutes), `H` (hours), or `D` (days), with an optional leading `-`.

### 🐛 Fixed — Time-Offset Units (`M`, `H`, `D`) Recognized as Values

In 2.1.0 the tokenizer did not have a dedicated token type for time-offset literals, so the suffixes `M`, `H`, and `D` in expressions like `LAST_DATETIME(GREEN, 4H)` were lexed as ordinary identifiers. The diagnostic provider then flagged them as **undefined parameters** and the rule evaluator threw `متغیر تعریف‌نشده: H` (or `M` / `D`), which made any rule that used a `LAST_DATETIME` offset unusable.

In 2.2.0 the tokenizer (`tokenize` in `strategy/strategy-evaluator.js`) gained a new `time-offset` token type that matches the pattern `<digits><M|H|D>`. The parser turns each such token into an AST node `{ kind: 'str', value: '4H', isTimeOffset: true }`, so it is now correctly carried through `evalAst` and `parseTimeOffsetToMs` as the offset value, rather than being looked up as a parameter name. Negative offsets (`-12H`) are also supported: the tokenizer emits a unary `-` followed by the time-offset token, and `evalAst` reconstructs the string `'-12H'` so that `parseTimeOffsetToMs` can parse the sign.

### 🐛 Fixed — Outdated `User-Agent` Warning Resolved

The 2.1.0 changelog shipped with an explicit note saying *"The `User-Agent` string for outbound HTTPS requests remains `GMO-VSCode-Extension/2.0.0` in this release and will be updated in a future minor release."* That deferral is now cleared: every outbound HTTPS request issued by the extension now carries an up-to-date `User-Agent: GMO-VSCode-Extension/2.2.0` header, matching the extension version, so server-side telemetry and access logs reflect the actual release the request originated from. The header was refreshed in all three HTTPS call sites:

- `extension.js` — Backtest API requests (`runBacktest`, `backtest`).
- `strategy/strategy-runner.js` — Strategy API requests (`runStrategy`, `parser`), covering both the `httpsGet` and `httpsPost` helpers.
- `hub/hub-client.js` — Hub API requests (login, strategy list, save, refresh, details).

The corresponding deferral note has been removed from this file.

### ➕ Added — Boolean Evaluation Line in Strategy Run Results

When the **Run Strategy** command (`F5`) renders its result panel, each rule previously showed two lines:

1. The original rule code (`#14 — SIGNAL = YELLOW -> SELL(1G) IF ...`)
2. The evaluated code with values substituted in (`YELLOW = YELLOW -> SELL(1G) IF 42 >= 40 AND 0 > 0 AND ...`)

In 2.2.0 a third line is appended that shows the **boolean outcome of every sub-expression**, so the user can immediately see which part of the condition caused the rule to fail. Example:

```
TRUE -> SELL(1G) IF TRUE AND FALSE AND TRUE OR TRUE
```

Implementation:

- A new helper `astToBoolDisplay(ast, context)` in `strategy/strategy-evaluator.js` walks the same AST as the existing `astToDisplayString` but, instead of substituting values, returns `TRUE` / `FALSE` for each sub-expression that yields a boolean:
  - `AND` / `OR` — each side is recursively converted to its boolean outcome.
  - Comparison operators (`>`, `<`, `>=`, `<=`, `=`, `<>`) — the overall comparison result is returned as `TRUE` / `FALSE`.
  - Arithmetic operators (`*`, `+`, `-`, `/`) — the value display is preserved (e.g. `23832700 * 1.005`), since they typically appear inside a comparison rather than as a standalone boolean.
  - `NOT` — the negated boolean result is returned.
  - Variables and function calls — if they evaluate to a boolean, `TRUE` / `FALSE` is returned; otherwise the value display is kept.
- `evaluateRule` now also produces a `boolDisplay` field of the form `<TRUE|FALSE> -> <action>[ IF <bool-expr>]`, where the leading `TRUE` / `FALSE` reflects whether the `SIGNAL = <value>` half matched. This field is propagated through `evaluateStrategy` and surfaced in the result panel.
- `renderRulesList` in `strategy/strategy-runner.js` renders the new line inside a `.rule-bool` block, with `TRUE` tokens colored green (`.bool-true`) and `FALSE` tokens colored red (`.bool-false`). The coloring is applied after `escapeHtml`, so it is safe from HTML injection via field values.

### 🔧 Changed — TRADERS QuickPick Labels Show Sentiment Strength

In 2.1.0 the `FIELD(9)` (TRADERS) QuickPick grouped every non-zero value under a bare `خریداران` (buyers) or `فروشندگان` (sellers) label, with no indication of how strong the sentiment was. In 2.2.0 each of the seven enum values carries its own label, including the strength tier:

| Value | Old label | New label |
|---|---|---|
| `-3` | فروشندگان | فروشندگان - قوی |
| `-2` | فروشندگان | فروشندگان - متوسط |
| `-1` | فروشندگان | فروشندگان - محتاط |
| `0`  | خنثی | خنثی |
| `1`  | خریداران | خریداران - محتاط |
| `2`  | خریداران | خریداران - متوسط |
| `3`  | خریداران | خریداران - قوی |

The previous sign-based fallback is retained in the mapping's default branch, so any future enum value added to `strategy/strategy-fields.js` will still get a sensible label rather than rendering as `undefined`.

### 🔧 Changed — Field Index Hover Tooltips Expanded

The hover tooltips shown when the cursor rests on `FIELD(n)` inside the `PARAMETERS` block (served by `FIELD_INDEX_MEANINGS` in `providers/hover-provider.js`) have been expanded to spell out the meaning of every enum value, instead of only listing the value range. The updated tooltips:

| Field | Old tooltip | New tooltip |
|---|---|---|
| `FIELD(6)` | `پیشنهاد GmoML (۰–۴)` | `پیشنهاد GmoML (0 = معامله نکن/1 = خرید کن/2 = فروش کن/3 = خرید محدود/4 = فروش محدود)` |
| `FIELD(7)` | `رژیم بازار (-1/0/1)` | `وضعیت بازار (0 = خنثی/1 = صعودی/-1 = نزولی)` |
| `FIELD(8)` | `عامل رخداد سیگنال (0/1/2)` | `عامل رخداد سیگنال (0 = تغییرات آستانه/1 = هشدار زودهنگام/2 = جهش ناگهانی قیمت)` |
| `FIELD(9)` | multi-line layout with stray `\n` and inconsistent spacing | `وضعیت معامله‌گران (0 = خنثی/1 = خریداران محتاط/2 = خریداران متوسط/3= خریداران قوی/-1 = فروشندگان محتاط/-2 = فروشندگان متوسط/-3 فروشندگان قوی)` |
| `FIELD(10)` | `فاصله از سطح محوری (-10~-1/0/1~10)` | `فاصله از سطح محوری` |

The previous `FIELD(9)` tooltip used literal `\n` sequences inside the string, which rendered as a multi-line tooltip with awkward spacing; it has been collapsed to a single slash-separated line consistent with the other fields.

### 📝 Notes — Compatibility

- No new `activationEvents`, `commands`, `menus`, `keybindings`, `configuration`, or `configurationDefaults` were added to `package.json` — only the version number was bumped from `2.1.0` to `2.2.0`.
- This release is a **drop-in upgrade** for end users. No settings need to be reconfigured; existing strategies, Hub sessions, and stored tokens continue to work unchanged.
- The deferral note about `User-Agent` that appeared in the 2.1.0 changelog has been retired.

---

## 🎉 [2.1.0] — 2026-12-05

A maintenance and user-experience release focused on two themes: **native VS Code theming for every webview panel**, and **fixing a long-standing limitation of the `NOT` operator in rule conditions**. There are no new commands, settings, or activation events — users can upgrade in place.

### 🔧 Changed — Webview Theming Overhaul

All three webview panels — **Run Strategy** (`extension.js`), **Backtest** (`strategy/strategy-runner.js`), and **Hub Strategy Details** (`commands/hub-show-details.js`) — have been rewritten to drop their hard-coded colors in favor of VS Code theme variables. The panels now adapt to Light, Dark, and High-Contrast themes automatically and no longer assume a white background.

The full set of CSS variables now used:

| Area | Variables |
|---|---|
| Page background & text | `--vscode-editor-background`, `--vscode-editor-foreground`, `--vscode-descriptionForeground` |
| Links & headings | `--vscode-textLink-foreground`, `--vscode-focusBorder` |
| Cards & boxes | `--vscode-textBlockQuote-background`, `--vscode-editorWidget-background`, `--vscode-panel-border`, `--vscode-widget-border` |
| Buttons & highlights | `--vscode-button-background`, `--vscode-button-foreground`, `--vscode-list-hoverBackground`, `--vscode-textCodeBlock-background` |
| Success / error / warning | `--vscode-testing-iconPassed`, `--vscode-testing-iconFailed`, `--vscode-editorError-foreground`, `--vscode-editorWarning-foreground`, `--vscode-inputValidation-*` |
| Diff-style blocks | `--vscode-diffEditor-insertedTextBackground`, `--vscode-diffEditor-removedTextBackground`, `--vscode-errorForeground` |
| Fonts | `--vscode-font-family`, `--vscode-font-size`, `--vscode-editor-font-family`, `--vscode-editor-font-size` |

Every variable carries a hard-coded fallback value (for example `var(--vscode-editor-background, #1e1e1e)`), so the panels keep rendering correctly even under custom themes that do not define every key.

### 🔧 Changed — Brand Color Preservation

The Hub Strategy Details panel preserves the GMO brand identity through a dedicated `:root` block that defines four custom variables on top of the VS Code theme:

```css
--gmo-accent: #e8a838;
--gmo-ok:     var(--vscode-testing-iconPassed, #22a67e);
--gmo-warn:   var(--vscode-editorWarning-foreground, #e8b82a);
--gmo-bad:    var(--vscode-editorError-foreground, #dc3545);
```

Status badges (`good` / `warn` / `bad` / `public` / `private`) and the brand accent line use these variables, so the golden GMO identity stays recognizable while every state color still follows the active theme (e.g. status-ok turns red under a high-contrast error theme instead of staying hardcoded green).

### 🔧 Changed — Respect User Font Settings

Body text in every panel now uses `var(--vscode-font-family, 'Segoe UI')` / `var(--vscode-font-size, 14px)` and code blocks use `var(--vscode-editor-font-family, Consolas)` / `var(--vscode-editor-font-size, 13px)`. The Yekan, Vazir, Tahoma, and Consolas font stacks remain as fallbacks. As a result, the panels now respect the user's `editor.fontSize` and `editor.fontFamily` settings instead of always rendering at 14 px / 13 px.

### 🐛 Fixed — `NOT` Operator in Rule Conditions

In 2.0.0, the `NOT` operator could only appear at the **very beginning** of a logical expression (`NOT PIVOTPOINT = 0`). After `AND` or `OR`, `NOT` was not accepted and the parser would reject the rule. In 2.1.0 a new `parseNotExpr` layer was added to the expression evaluator (`strategy/strategy-evaluator.js`), so `NOT` is now legal both at the start and after `AND`/`OR`.

Examples now accepted:

```gmo
RULES:
  SIGNAL = GREEN -> BUY(1G)  IF CONFIDENCE >= 40 AND NOT PIVOTPOINT = 0
  SIGNAL = RED   -> SELL(1G) IF NOT TRADERS = 0 OR NOT PIVOTPOINT = 0
END
```

Semantics:

- `NOT` binds only to the **single `comparison` immediately after it** (it does not propagate across `AND`/`OR`).
- Recursive negation `NOT NOT A` is accepted and double-negates back to `A`.
- To negate a grouped sub-expression, use parentheses: `NOT (A AND B)`.

The grammar comment at the top of `ExprParser` has been updated to document the new `notExpr` layer:

```
logical    := notExpr ( ( AND | OR ) notExpr )*
notExpr    := NOT notExpr | comparison
```

### 🗑️ Removed — Hard-Coded Content-Security-Policy

The `<meta http-equiv="Content-Security-Policy">` tag that previously locked the Run Strategy and Backtest panels to `style-src` / `font-src` from `https://www.ghadirinews.ir` has been removed. The panels now render entirely from local CSS and the bundled Yekan/Vazir/Segoe UI/Consolas fallback fonts, with no dependency on the remote host.

### 📝 Notes — Compatibility

- No new `activationEvents`, `commands`, `menus`, `keybindings`, `configuration`, or `configurationDefaults` were added to `package.json` — only the version number was bumped from `2.0.0` to `2.1.0`.
- This release is a **drop-in upgrade** for end users. No new settings need to be configured; existing strategies, Hub sessions, and stored tokens continue to work unchanged.
- The `User-Agent` string for outbound HTTPS requests remains `GMO-VSCode-Extension/2.0.0` in this release and will be updated in a future minor release.

---

## 🎉 [2.0.0] — 2026-11-22

A major release that turns the extension from a syntax + backtest tool into a complete language workbench with cloud sync and local strategy execution.

### ➕ Added — GMO Strategy Hub

- **New sidebar view** (`gmoHubView`) in the VS Code activity bar, labeled **GMO Strategy Hub**, with a dedicated icon (`media/gmo-hub-icon.svg`).
- **Hub Tree Provider** that lists your cloud strategies in two groups: **My Strategies** and **Forked**. The list is cached for 5 minutes (`hub-cache.js`) and refreshed on demand.
- **Welcome view** shown in the Hub sidebar when the user is not logged in, with a one-click `GMO: Login` link.
- **Hub status bar** (left-aligned) that shows `Hub: <name> v<version>` whenever the active editor is a Hub-connected `.gmo` file.
- **Hub session tracking** (`hub/hub-session.js`) — every file opened from the Hub is associated with its Hub metadata so that Save / Refresh / Disconnect can act on it.
- **Hub HTTP client** (`hub/hub-client.js`) with BOM-tolerant JSON parsing, structured errors (`{ ok, error: { code, message } }`), and authentication via the shared `gmo.token`.
- **Hub error catalog** (`hub/hub-errors.js`) that translates API error codes into friendly Persian messages.

### ➕ Added —  Hub Commands

| Command | Shortcut | Description |
|---|---|---|
| `GMO Hub: Refresh` | — | Reload the Hub sidebar (clears cache) |
| `GMO Hub: Open Strategy` | — | Download a Hub strategy as a local `.gmo` file |
| `GMO Hub: Save to Hub` | `Ctrl+Alt+S` | Push local edits of a Hub-connected file back to the cloud |
| `GMO Hub: Refresh from Hub` | — | Overwrite the local copy with the latest cloud version |
| `GMO Hub: Disconnect` | — | Detach the active file from its Hub entry |
| `GMO Hub: Show Details` | — | View full metadata of a Hub entry |

The four editor-context commands (`Save to Hub`, `Disconnect`, `Format Document`, `Refresh Diagnostics`) are now grouped under `1_modification` in the right-click menu, alongside `Run Backtest` and the new `Run Strategy` under `navigation`.

### ➕ Added —  Run Strategy

- **New command `GMO: Run Strategy`**, bound to **F5**, that executes a strategy locally:
  1. Parses the strategy with the shared `parser.js` and extracts every `FIELD(n)` used in `PARAMETERS` and `RULES`.
  2. Prompts the user for each field value via InputBox, with type-aware validation (number, date, time, enum, free string) and sensible defaults taken from `strategy/strategy-fields.js`.
  3. Calls every statistical function used in the rules (`LAST_CONFIDENCE`, `LAST_PRICE`, `LAST_DATETIME`, `MIN_*`, `MAX_*`, `AVG_*`) in parallel via the official Strategy API.
  4. Substitutes the field values and the function results into each rule with a built-in expression evaluator (`strategy/strategy-evaluator.js`).
  5. Renders the result in a side webview panel with four sections: **parameters table**, **rules list** (matched vs. not matched), **errors list**, and the **strategic code interpretation** produced by the parser API.
- **Strategy runtime modules**: `strategy/strategy-runner.js`, `strategy/strategy-evaluator.js`, `strategy/strategy-fields.js`, `strategy/strategy-constants.js`.

### ➕ Added —  Language Intelligence (12 Providers)

A shared parser (`parser.js`) and a shared diagnostic-code catalog (`codes.js`) now power a full set of language features:

- **Go to Definition** (`providers/definition-provider.js`) — F12 / Ctrl+Click on a parameter name in `RULES` jumps to its declaration in `PARAMETERS`. Reserved words, signals, actions, functions, and keywords are ignored.
- **Find All References** (`providers/reference-provider.js`) — Shift+F12 lists every usage of a parameter across the document.
- **Rename Symbol** (`providers/rename-provider.js`) — F2 safely renames a parameter and every reference. Strings, comments, and reserved words are not touched. The new name must match `[A-Za-z_][A-Za-z0-9_]*`.
- **Live Diagnostics** (`providers/diagnostic-provider.js`) — 20 rules across three categories, plus 3 warnings:
  - **Structural**: missing `END`, missing `STRATEGY`, missing `VERSION`, invalid `VERSION` (not a token and not a number), invalid `TOKEN` (not 64 hex chars), token block without `TOKEN`.
  - **Parameters**: duplicate parameter name, invalid parameter name (resembling a reserved word), empty parameter expression.
  - **Rules**: undefined parameter in `RULES`, unknown statistical function, invalid `LAST_DATETIME` value, `BUY`/`SELL` without the `G` unit, invalid `BUY`/`SELL` arguments (malformed `source:value`), rule without `->`, rule without a signal, rule without an action.
  - **Warnings**: contradictory `GmoML` value for the signal type, contradictory `MARKET` value for the signal type, unreachable rule (after an unconditional rule for the same signal).
  - Diagnostics are debounced (default 250 ms) and re-run on save and on `GMO: Refresh Diagnostics`.
- **Quick Fixes / Code Actions** (`providers/code-action-provider.js`) — one-click fixes mapped to every diagnostic code above (e.g. add missing `END`, add missing `STRATEGY`, add `VERSION 1.0`, replace invalid `TOKEN` with a placeholder, define an undefined parameter in `PARAMETERS`, remove a duplicate parameter line, fill an empty parameter expression with `FIELD(0)`, add the missing `G` unit, insert `->` at the right place, append the `H` unit to an invalid `LAST_DATETIME` value). Two custom refactor actions are also available: **Convert to token block** and **Add missing standard PARAMETERS**.
- **IntelliSense Completion** (`providers/completion-provider.js`) — context-aware suggestions:
  - Inside `PARAMETERS`: standard parameter names (`SIGNAL`, `CONFIDENCE`, `DATETIME`, `PRICE`, `GMOML`, `MARKET`, `FACTOR`, `TRADERS`, `PIVOTPOINT`) with their canonical `FIELD(n)` expressions.
  - Inside `RULES`: declared parameters, signals, actions, and statistical functions.
  - After `IF`: parameters and logical operators.
  - Inside a token block: `REVISION`, `PUBLISHER`, `TOKEN`.
  - After `LAST_DATETIME(`: time units `M`, `H`, `D`.
- **Hover Tooltips** (`providers/hover-provider.js`) — hover any parameter, `FIELD(n)`, statistical function, signal name, or `BUY`/`SELL` action for a Markdown description with usage examples and the full field-index table.
- **Document Symbols / Outline** (`providers/document-symbol-provider.js`) — the VS Code outline view shows `STRATEGY` → `PARAMETERS` (with each parameter as a Variable) → `RULES` (with each rule labeled `SIGNAL = X -> ACTION`) → `END`.
- **Code Folding** (`providers/folding-provider.js`) — fold `PARAMETERS`, `RULES`, the full `STRATEGY`…`END` range, token blocks, consecutive comments, and multi-line rules. Shortcuts: `Ctrl+Shift+[` / `Ctrl+Shift+]`.
- **Signature Help** (`providers/signature-help-provider.js`) — when typing inside a function's parentheses, the extension shows the function signature, highlights the active argument, and shows a short description for each parameter. Triggered on `(` and `,`.
- **Inlay Hints** (`providers/inlay-hints-provider.js`) — three kinds of inline annotations:
  - The meaning next to each `FIELD(n)` (e.g. "confidence", "price").
  - The return type next to each statistical function (e.g. "number", "date").
  - The value type next to each `PARAMETERS` expression (e.g. "number", "string", "date+time").
- The extension sets `editor.inlayHints.enabled` to `onUnlessPressed` by default, so inlay hints are visible and disappear while holding `Ctrl+Alt`.

### ➕ Added —  Signal Record Fields

- **`FIELD(9)` — TRADERS**: trader sentiment, an enum from `-3` to `3` (`-3`…`-1` = sellers, `0` = neutral, `1`…`3` = buyers).
- **`FIELD(10)` — PIVOTPOINT**: distance of the current price from the pivot level, an integer in the range `-10` to `10` (positive = above pivot, negative = below pivot).
- The hover, signature-help, and inlay-hint dictionaries have been updated to describe both new indices, and the IntelliSense completion list now suggests `TRADERS` and `PIVOTPOINT` as standard parameter names.

### ➕ Added —  Token Block Format

- **New keywords**: `REVISION`, `PUBLISHER`, `TOKEN`. A strategy can now be declared as a Hub-distributed token reference using `VERSION token`, a `REVISION` line, an optional `PUBLISHER:` line, and a 64-hex-character `TOKEN:` line, terminated by `END`.
- The parser, diagnostics, completion, hover, and folding providers have been updated to recognize the token block structure.
- **New snippet `gmo-strategy-token`** inserts a complete token block template in one Tab trigger.

### ➕ Added —  Snippets

- `gmo-strategy-token` — full token block template (NEW).
- `gmo-last-price` — `LAST_PRICE(GREEN)` (NEW).
- `gmo-max-pricef` — `MAX_PRICE(GREEN, 5)` (NEW).
- `gmo-min-price` — `MIN_PRICE(GREEN, 5)` (NEW).
- `gmo-avg-price` — `AVG_PRICE(GREEN, 5)` (NEW).
- `gmo-max-conf` — `MAX_CONFIDENCE(GREEN, 5)` (NEW).
- `gmo-min-conf` — `MIN_CONFIDENCE(GREEN, 5)` (NEW).
- `gmo-avg-conf` — `AVG_CONFIDENCE(GREEN, 5)` (NEW).
- `gmo-signal-field-name` … `gmo-signal-field-pivotpoint` — one shortcut per `FIELD(n)` for indices 0 to 10 (NEW).
- The existing `gmo-strategy` and `gmo-signal-record` snippets now include the two new standard fields `TRADERS = FIELD(9)` and `PIVOTPOINT = FIELD(10)`.

### ➕ Added —  Settings

| Setting | Type | Default | Description |
|---|---|---|---|
| `gmo.diagnostics.enabled` | Boolean | `true` | Enable live diagnostics |
| `gmo.diagnostics.debounceMs` | Number | `250` | Delay (ms) before running diagnostics after typing |
| `gmo.diagnostics.showWarnings` | Boolean | `true` | Show warnings alongside errors |
| `gmo.hover.enabled` | Boolean | `true` | Enable hover tooltips |
| `gmo.completion.enabled` | Boolean | `true` | Enable IntelliSense completion |
| `gmo.inlayHints.showFieldMeaning` | Boolean | `true` | Show the meaning next to `FIELD(n)` |
| `gmo.inlayHints.showReturnType` | Boolean | `false` | Show the return type next to statistical functions |
| `gmo.inlayHints.showParamType` | Boolean | `true` | Show the value type next to `PARAMETERS` |
| `gmo.hub.enabled` | Boolean | `true` | Enable Hub integration (sidebar, commands, network calls) |
| `gmo.hub.downloadFolder` | String | `""` | Folder where Hub strategies are saved locally |

### ➕ Added —  Project Structure

- **`parser.js`** — shared parser for document structure (headers, `PARAMETERS`, `RULES`, token blocks) and helpers (`isSignal`, `isAction`, `isFunction`, `isKeyword`, `isLogicalOp`, `parseDocument`).
- **`codes.js`** — shared catalog of diagnostic codes used by both the diagnostic provider and the code-action provider, removing any circular dependency between them.
- **`hub/`** module — `hub-constants.js`, `hub-errors.js`, `hub-client.js`, `hub-cache.js`, `hub-session.js`.
- **`strategy/`** module — `strategy-runner.js`, `strategy-evaluator.js`, `strategy-fields.js`, `strategy-constants.js`.
- **`providers/`** module — one file per language feature (definition, hover, reference, rename, diagnostic, completion, code-action, document-symbol, folding, signature-help, inlay-hints).
- **`views/`** module — `hub-tree-provider.js`.
- **`commands/`** module — `hub-refresh.js`, `hub-open-strategy.js`, `hub-save-to-hub.js`, `hub-refresh-from-hub.js`, `hub-disconnect.js`, `hub-show-details.js`, `_helpers.js`.
- **`media/gmo-hub-icon.svg`** — activity-bar icon for the Hub view.
- New `lint` script in `package.json` that runs `node -c` syntax checks across every source file.
- New `publish` script (`vsce publish`) in `package.json`.
- `Linters` added to the `categories` list.
- Persian search keywords (`طلا`, `استراتژی`, `معاملات`, `بک‌تست`, `مخزن`) and English keywords (`hub`, `goldai`, `gmo-strategy`) added to `package.json`.

### 🔧 Changed — Unified Authentication

- **Single token** `gmo.token` (stored in `context.secrets`) is now shared across **Backtest**, **Run Strategy**, and **Strategy Hub**. Logging in once enables everything; logging out clears the token everywhere and resets the Hub view to its not-logged-in welcome state.
- The `User-Agent` header for all HTTPS requests now reports `GMO-VSCode-Extension/2.0.0`.
- When a Backtest response returns `..!` (invalid token), the extension now also resets the Hub session and tree, in addition to clearing the token and prompting for re-login.
- After a successful login, the Hub tree is force-reloaded automatically so the sidebar reflects the new account without manual action.

### 🔧 Changed — Backtest

- The Backtest flow now also calls the **Parser API** (`/cmd/gmo/v1/STRATEGY/parser/`) in parallel with the Backtest API and renders the strategic code interpretation in the same result panel, under a dedicated **"Strategic code interpretation"** section.
- The result webview styling has been refined: dedicated table styles (header background `#0a2b5c`, zebra-striped rows), `code` chip styling, RTL layout preserved.

### 🔧 Changed — Menus & Activation

- All commands now carry a `category` (`GMO` or `GMO Hub`) and an `icon` (codicon), so they render consistently in the Command Palette and the Hub view.
- The editor context menu is reorganized: `Run Backtest` and `Run Strategy` sit under `navigation`; `Save to Hub`, `Disconnect`, `Format Document`, and `Refresh Diagnostics` sit under `1_modification`.
- `activationEvents` extended with `onView:gmoHubView` and all new `gmo.hub.*` / `gmo.runStrategy` / `gmo.refreshDiagnostics` commands.
- `viewsWelcome` content added to greet users who have not yet logged in.

### 🔧 Changed — Description

- `package.json` `description` updated to **"GMO Strategy language support (Strategy Hub + simulation execution)"** to reflect the new capabilities.

---

## 🎉 [1.1.0] — 2026-11-02

### 🐛 Fixed 

- **Theme colors now apply correctly in VS Code's default theme** — Syntax highlighting colors (keywords, signals, actions, functions, variables, numbers, strings, and operators) are now consistently applied even when using VS Code's built-in *Light*, *Dark*, or *High Contrast* themes, not just the dedicated **GMO Strategy** theme. This was achieved by adding proper `configurationDefaults` for `editor.tokenColorCustomizations` in `package.json`.

### ➕ Added

- **Auto-formatting support** for `.gmo` files:
  - `Shift+Alt+F` / `Shift+Option+F` (macOS) to format manually
  - Works with VS Code's `editor.formatOnSave`
  - Aligns `=` in `PARAMETERS` and `->` in `RULES`
  - Normalizes operator spacing, indentation, and trailing whitespace
- **New settings** under `gmo.format.*`:
  - `indentSize`, `useTabs`, `alignAssignments`, `alignArrow`,
    `uppercaseKeywords`, `addSpaceAroundOperators`,
    `trimTrailingSpaces`, `finalNewline`
- **New command**: `GMO: Format Document`
- **New snippet: `gmo-signal-record`** — Quickly insert the full standard set of signal record fields (`SIGNAL`, `CONFIDENCE`, `DATETIME`, `PRICE`, `GmoML`, `MARKET`, `FACTOR`) with a single Tab trigger. Ideal for bootstrapping the `PARAMETERS:` block of any new strategy.

### 🔧 Changed

- Bumped extension version from `1.0.0` → `1.1.0`.

---

## 🎉 [1.0.0] — Initial Release

### ➕ Added

- Full **GMO Strategy Language** (`.gmo`) support in VS Code:
  - Syntax highlighting via TextMate grammar (`gmo.tmLanguage.json`)
  - Language configuration (comments, brackets, auto-closing pairs, indentation rules)
  - Dedicated **GMO Strategy** light theme (`gmo-color-theme.json`)
- **Secure login** using VS Code's native Secret Storage (`context.secrets`)
- **One-click backtesting** against 30-day and 60-day historical windows
  - Side-panel result viewer with Persian RTL layout and Yekan/Vazir fonts
  - Automatic token validation and re-login prompt on expiry
- **Status bar indicator** showing the currently logged-in phone number
- **Ready-to-use snippets**:
  - `gmo-strategy` — Full strategy template
  - `gmo-buy` / `gmo-sell` — Single-condition trade rules
  - `gmo-buy-multi` / `gmo-sell-multi` — Multi-source trade rules
  - `gmo-last-conf` / `gmo-last-dt` — Statistical function shortcuts
- **Commands & shortcuts**:
  - `GMO: Login`, `GMO: Logout`, `GMO: Show Token`
  - `GMO: Run Backtest` — `Ctrl+Shift+B` (also available via right-click context menu)
- Editor context menu integration for `.gmo` files

---

## 🔗 Links

- [Repository](https://github.com/ghadirisoft/gmo-strategy-language-extension)
- [Report a Bug](https://github.com/ghadirisoft/gmo-strategy-language-extension/issues)
- [Smart Gold Trading Decision Assistant](https://www.ghadirinews.ir/news/economy/bank/tools/gold-market/)
- [GMO Strategy Hub](https://www.ghadirinews.ir/news/economy/bank/tools/gold-market/strategy/hub/)
- [GMO Strategy Language Reference](https://www.ghadirinews.ir/news/economy/bank/tools/gold-market/strategy/reference/)
