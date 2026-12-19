# Implementation decisions

Where the code departs from `docs/design` (v0.4), and why. Everything else follows the spec as
written.

---

## 1. The grid is our own plain DOM, not `jspreadsheet-ce`

**Design:** §15.1 picks `jspreadsheet-ce` v5, with plain `<table>` plus own handlers named as the
fallback (§18, "Fallback je plain `<table>`, ne engine").

**Built:** the fallback, deliberately, from the start — `src/view/GridHost.ts`.

Reasoning:

- **Every constraint in §8–§10 fights the library.** CSS custom properties for column widths and
  a constructable stylesheet for row heights (§8.5), `activeDocument`/`ownerDocument` instead of
  the globals (§8.5/3), freeze via sticky offsets we compute, grow-on-demand (§9), an own undo
  stack (§13.2), a `Scope`-based key map (§10), paste through `evt.defaultPrevented` (§9). Each of
  those is something `jspreadsheet-ce` also does, its own way, on the global `document`.
- **The one risk §15.1 says to verify first is unverifiable from here.** "Does it work in an
  `ItemView` and in a popped-out window?" can only be answered by running Obsidian. Choosing the
  option that cannot fail that test removes the risk instead of deferring it.
- **D8 made it cheap.** Without virtualization the grid is a flex table with a selection model.
- **Bundle:** `main.js` is ~107 kB against the ~1 MB budget, with no runtime dependencies at all.

Cost: no library to inherit behaviour from, so keyboard and selection semantics are ours to get
right. Mitigated by keeping every model mutation behind `GridHost.mutate()` and unit-testing the
operations directly.

## 2. Own parser and serializer instead of `@tgrosinger/md-advanced-tables`

**Design:** §6 says to use the library and not write our own.

**Built:** `src/model/parse.ts` and `src/model/serialize.ts`, ~250 lines together.

§6 then specifies the algorithm itself — the manual character scan for escaped pipes (because
`regex-lookbehind` rules out `/(?<!\\)\|/`), the exact serializer steps, and a sparse cell map
where an empty cell is absent. `md-advanced-tables` is built around a text-buffer/cursor model for
formatting a table in place in an editor, not around "markdown ↔ sparse cell map", so adapting it
would have been more code than implementing §6 directly — and every line of it would still have
needed the round-trip suite that now covers 19 pathological tables.

## 3. Own XLSX writer instead of `exceljs`

**Design:** §14 picks `exceljs` with a lazy import, and names "vlastní minimální XLSX zipper" as
the fallback if Node builtins get in the way.

**Built:** the fallback — `src/feature/zip.ts` (stored-only ZIP, ~150 lines) plus
`src/feature/exportXlsx.ts`.

Reasoning: `no-nodejs-modules` only tolerates Node builtins behind a `Platform.isDesktop` guard,
and an esbuild shim for `stream`/`zlib`/`buffer` is exactly the kind of thing that breaks on an
app update. D1 already removed the features `exceljs` would be buying us — no colours, no merged
cells — so what remains is cell values, column widths, a bold frozen header row and per-column
alignment. That is a few XML files in a zip, worth ~10 kB rather than ~1 MB, with no lazy-load
path to get wrong. `tests/export.test.ts` walks the produced archive, verifies every CRC, and the
output has been re-read with an independent ZIP implementation.

## 4. Open questions from §17, resolved

**§17/1 — saving.** Autosave is the default, exactly as §13.2 describes (800 ms debounce, plus on
`onClose` and on tab blur). Because the section flags the cost for git-tracked vaults and Obsidian
Sync, `saveMode: 'manual'` is also a setting: the status bar then shows an explicit *Unsaved*
state and waits for Ctrl+S or the `Save grid to note` command.

**§17/2 — popout windows.** Supported. Every document and window reference goes through
`ownerDocument` / `ownerDocument.defaultView` (or `.win`), which is what decision 1 above buys.

**§17/3 — publishing.** Built to community-store standards: the Obsidian ESLint plugin is a
blocking CI step at zero errors *and* zero warnings, and the naming, manifest and release rules of
§15.3 are followed. BRAT or manual installation works from the same artefacts.

## 5. Smaller deviations

- **`anchorStrategy` semantics (§7, layer 3).** The setting reads as three thresholds for the same
  offer rather than three different mechanisms: `fingerprint` (default) offers a block ID after
  the *second* failed layer-2 resolution for a file, `ask` offers on the first, `blockId` adds one
  when a table is opened. Nothing is ever added without an explicit confirmation except under
  `blockId`, which is itself an explicit opt-in.
- **External change with nothing unsaved.** §13.2 says an externally changed region raises the
  conflict banner and is never resolved automatically. That applies when the grid has unsaved
  edits. When it does not, the note's version is adopted and a notice says so — there is nothing
  to lose, and a banner demanding a decision between two identical outcomes is worse.
- **Rows longer than the header.** GFM drops the overflow cells. The parser keeps them, so opening
  and saving such a table widens the header instead of silently deleting a user's text. Covered by
  a round-trip test.
- **Column cap of 128.** Column widths rely on one pre-generated CSS rule per index (§8.5/1), so
  the cap is whatever `styles.css` was generated for. `scripts/gen-styles.mjs` reads `MAX_COLS`
  from `src/view/constants.ts`; CI fails if the committed CSS is stale.
- **Tab title after a rename.** The view follows the renamed file correctly, but Obsidian's typed
  API has no supported way to force a tab header repaint, so the tab keeps its original label
  until it is reopened. Cosmetic only.
- **`setDestructive()`** would raise `minAppVersion` to 1.13.0 for one button style, so the banner
  and modal use the `mod-warning` class directly.
- **`getSettingDefinitions()`** (Obsidian 1.13+ declarative settings) is not in the `obsidian`
  typings this builds against, and `minAppVersion` is below 1.13, where `display()` is the correct
  implementation. `settings-tab/prefer-setting-definitions` is switched off in `eslint.config.mjs`
  with that reasoning; `settings-tab/require-display` keeps us honest.

## 6. Still only answerable by running Obsidian

§16 lists four of these; three now have a definite answer and one does not.

1. ~~Does `jspreadsheet-ce` behave in an `ItemView` and a popout?~~ Not applicable — decision 1.
2. ~~Does `exceljs` survive esbuild?~~ Not applicable — decision 3.
3. **Does `adoptedStyleSheets` work in the Obsidian renderer and in a popout?** Handled either
   way: `GridStyles` probes for it at mount, falls back to per-row `setCssStyles` (the sanctioned
   dynamic-style API, so no lint exception is needed), and the status bar says which path is live.
4. **Do the §7 scoring weights hold up on real notes?** Open, as the design predicts. The weights
   are the spec's, the decisive margin is 30, and everything below it asks the user. The failure
   mode is therefore "asks too often", not "opens the wrong table" — `tests/anchor.test.ts`
   pins that direction.

## 7. Renamed to Markdown Spreadsheets

**Design:** §15.3 fixes the naming rules, not the name; the plugin shipped 0.1.0 as
`markdown-grid` / "Markdown Grid".

**Built:** `markdown-spreadsheets` / "Markdown Spreadsheets", matching the repository.

What the rename touches, and the cost of each:

- **`manifest.json` `id`.** Obsidian keys the plugin folder and `loadData()`/`saveData()` off it,
  so an existing 0.1.0 install becomes a second, separate plugin and its sidecar — column widths,
  row heights, freeze state, the ten backups per table — is not carried over. Nothing in the notes
  is affected, because none of that ever lived there (§8.4). Uninstall the old one.
- **`VIEW_TYPE`,** now `markdown-spreadsheet-view`. A saved workspace that had a grid tab open
  reopens it as an empty pane once; closing and reopening the table fixes it for good.
- **The CSS prefix,** `mg-` → `mds-`, including the generated per-column rules. A user snippet
  written against the old class names needs the same substitution.

## 8. Rendered cells by default

**Design:** §5 makes raw the default and calls rendered mode the perf risk.

**Built:** `defaultRenderMode: "rendered"`.

The risk §5 names is real but bounded by what is already implemented: only cells that intersect
the viewport are rendered, and identical content is rendered once and cloned by content hash. What
§5 did not weigh is the cost of the other default — a column of wikilinks or footnotes is close to
unreadable as raw text, which is most of the value of a grid view gone. `Home ▸ Raw` toggles per
tab and the setting flips the default back; editing a cell always shows the raw Markdown, so the
D2 hazard (a WYSIWYG round trip) never arises.

## 9. The ribbon is not laid out like Excel's

**Design:** §11 describes Excel's ribbon — groups with the label under the buttons, every action a
labelled button.

**Built:** the same four tabs and the same grouping, presented as a segmented tab control with the
group name above its actions, related actions folded into segmented icon clusters (alignment,
emphasis, insert/delete, freeze), and the whole panel collapsible from the tab strip.

The tab and group structure of §11 is what makes the surface learnable; the button-per-action
rendering of it is what made four tabs of dense text unreadable. Icon clusters keep every action
one click away with its name in the tooltip and its `aria-label`, which is also what the
accessibility side of review asks for. `ribbonCollapsed` is a setting so the choice survives a
restart.

## 10. Grouping separators are validated, so dates are not numbers

`parseNumber` used to strip a repeated separator as grouping without checking the digit runs, so
`07.07.2026` parsed as 7 072 026 and Excel export wrote `07072026`. A separator is now only
dropped when the runs it separates are real thousands groups (1–3 digits, then exactly 3), which
keeps dotted dates, `1.2.3` and `10.000.5` on the text path. Dates are exported as text rather
than as Excel serial numbers on purpose: `07.07.2026` and `07/07/2026` cannot be told apart
without guessing a locale, and guessing wrong silently rewrites the day and the month.

## 11. The in-note button decorates the rendered DOM only

*Placement superseded by decision 18; the reasoning about not touching the note still holds.*

`Table ▸ Edit` on a note's table is a Markdown post processor: it wraps the rendered `<table>` and
adds a hover button. The note's text is never touched, which keeps it inside the §7 rule that the
note is only marked up on explicit opt-in — a block ID still needs confirmation. The source line
comes from `getSectionInfo`, so the button opens the table it sits on instead of an index guess; a
table inside a callout or an embed has no section info and falls back to the picker.

## 12. A code span needs its closing backticks

**Design:** §6 gives `splitRow` as a toggle — every backtick flips an `inCode` flag, and an
escaped character is skipped even inside code.

**Built:** a backtick run opens a code span only when a run of the same length closes it later on
the line, and backslashes do not escape inside the span (both CommonMark §6.1).

The literal algorithm corrupts tables. One unmatched backtick — `it's a ` tick` — left `inCode` set
to the end of the line, so every remaining pipe stopped separating cells and the next save wrote the
rest of the row as one cell with escaped pipes. `` `a\` `` did the same, because the backslash
"escaped" the closing backtick. Balanced spans still protect their pipes exactly as §6 intends, and
the round-trip suite has a case for each form.

## 13. A pipe the person escaped is not escaped again

`escapeCell` escapes a `|` only when it follows an even run of backslashes. The parser never
produces a pipe after an odd run — it unescapes `\|` — so nothing read from a note serializes
differently. What changes is a cell where someone typed Markdown: `a \| b` used to become
`a \\| b`, an escaped backslash and a bare pipe, which the next read split into two cells, shifting
the rest of the row.

## 14. The alignment row must have as many cells as the header

`scanTables` now requires it, which is the GFM rule and what Obsidian's own table parser does.
Without it, `a | b` over `---` — a setext heading — was found as a table, and opening and saving it
rewrote the heading. A table the scanner no longer finds is one Obsidian does not render as a table
either.

## 15. A block ID after a blank line

Obsidian's documentation asks for the block ID of a structured block, a table included, on its own
line with a blank line before and after. `Writer.addBlockId` now writes it that way, preserving the
note's line endings, and `blockIdAfter` reads an ID either after one blank line or — as earlier
versions wrote it — directly below the table, so existing markers keep working.

## 16. Line endings are kept per line

`Writer` used to split the note on `/\r?\n/` and join it back with one detected ending, which
rewrote every line ending of a note that mixed CRLF and LF — a change well outside the table, and
one a Git diff shows as the whole file touched. `spliceLines` keeps each existing separator and
gives new lines the ending of the region they replace.

## 17. Versions remember why they were recorded

`BackupEntry.source` is `opened`, `saved` or `unsaved`. Only a save coalesces into a save (§13.2's
two-minute window from round three). Before this, the first autosave — 800 ms after the first
keystroke — overwrote the version recorded when the table was opened, so `Restore a version` could
not return to "before I started", which is what it is for.

`unsaved` is new: in manual save mode, closing a tab with unsaved edits used to discard them
silently, because `onClose` cannot be cancelled. The grid is now kept as a version and a notice
says so; the note is not touched.

## 18. The edit button lives in Live Preview; reading view is opt-in

Supersedes the placement in decision 11. Live Preview does not run Markdown post processors on
tables — Obsidian draws them with its own editable widget — so the button never appeared where
people edit, and it did appear in reading view and in PDF export, which run through the post
processor. A CodeMirror view plugin (`src/view/livePreviewButton.ts`) now adds the button to the
widget on first hover; CodeMirror ignores DOM changes inside widgets, and the note's text is never
touched. The reading-view button is behind `showTableButtonInReading`, off by default, and
`@media print` hides both regardless.

`@codemirror/view` and `@codemirror/state` are listed as dev dependencies at exactly the versions
the `obsidian` package pins: Obsidian provides them at runtime, `esbuild.config.mjs` already marks
them external, and `dependencies` stays empty.

## 19. Icons are lists of names

Obsidian ships one Lucide release, Lucide renames icons between releases, and an unknown name
renders as nothing — which is why the sort buttons had no icon. `src/view/icons.ts` gives every
icon a fallback list, newest name first, and uses the first one `getIcon` knows.

## 20. Translucent theme colours are overlays, never backgrounds

Obsidian's hover, selection and accent-tint variables are translucent. Used as the background of a
sticky header they let the scrolling cells show through — the column letters of the active column
were always see-through, because that column is always selected. Every cell and header now has an
opaque base, and those colours are laid over it as a gradient layer.

## 21. Formulas live in the cell, as an Obsidian comment

**Design:** D2 — no live formulas; `Calculate` inserts a literal value once.

**Built, at the user's request:** a cell may carry a formula after its value,
`**22 140** %%=SUM(B2:B3)%%`. The value is always a literal, so the note reads correctly in any
Markdown viewer; `%%…%%` is Obsidian's comment syntax, so Obsidian shows only the value and other
viewers show the formula as text after it. Nothing GFM cannot express is written: a comment is text.

Chosen over a comment line under the table (addresses go stale when rows are moved by hand) and over
the plugin's own data (formulas lost with the vault's plugin data). The grid recalculates inside
every `mutate()` — same undo step — and once when a table is opened; a value that changed while the
note was edited elsewhere becomes a normal, undoable edit. References are shifted on row and column
insert/delete like Excel's; sorting and moving rows do not rewrite them.

A display that already parses to the computed number is left as written. Formatting is locale
dependent, and rewriting `1 200` as `1,200` on a machine with another locale would turn every open
there into an edit — two devices would rewrite the note back and forth. `tests/formula.test.ts`
pins it.

The cell editor and the formula bar show a formula cell as `=EXPR`, not as its raw Markdown. This
is the one exception to "editing shows the raw Markdown" (invariant 7), and it is not a WYSIWYG
round trip: `rawFromEdit` rebuilds the stored form from the typed text and keeps the value's
emphasis layers; an untouched edit returns the original string byte for byte.

## 22. The ribbon's group labels sit under their actions

Supersedes the "group name above its actions" part of decision 9: the toolbar was redesigned as
underlined tabs over a panel of flat buttons, labels underneath, as Office does — the eye lands on
the buttons first. A setting reduces every button to its icon.

## 23. Tools, imports and suggestions are pure modules

Everything new that computes — `src/feature/transform.ts` (split, merge, de-duplicate, multi-key
sort, case, statistics, number formats, filter predicates), `series.ts` (fill series),
`formula.ts`, `importTable.ts`, `exportExtra.ts` — has no Obsidian import and is unit-tested. The
view layer only wires them to the ribbon, the commands and the dialogs in `src/view/toolModals.ts`.

## 24. The plugin runs on mobile, with a touch layout

**Design:** D7 — v1 is desktop-only (`isDesktopOnly: true`), because "a ribbon at 380 px is its
own project".

**Built:** at the author's request, that project. `isDesktopOnly` is `false`, and a grid opened in
the mobile app — or anywhere with `Touch layout` set to *Always* — uses the touch layout. Nothing
about the note, the write path or the anchor changes; this is the view only.

- **Gestures are recognised, not reimplemented.** A one-finger drag stays the browser's native
  scroll (`touch-action: pan-x pan-y`), and the browser announces it by cancelling the pointer. What
  is left — tap, long press, pinch — is `GestureTracker` in `src/feature/gesture.ts`, a pure state
  machine with its own tests. A gesture that ever had two fingers, or that the browser took over,
  never ends in a tap.
- **Tap selects; a tap on the selected cell edits.** The second tap is the double-click. It never
  follows a link in that cell: a column of `[[links]]` — the common case in rendered mode — could
  otherwise not be edited by touch at all. The long-press menu offers *Open link* instead.
- **Range mode replaces Shift.** Dragging across cells would fight scrolling, so a toggle in the
  action bar makes the next taps extend the selection. Starting an edit turns it off.
- **The emulated mouse events are ignored.** After a tap the browser fires `mousedown`, `dblclick`
  and, on Android, `contextmenu` for the same touch. `pointerdown` is `preventDefault`ed, which
  suppresses most of them, and the mouse handlers additionally stand down for 800 ms after a touch.
- **Desktop-only gestures stay desktop-only.** The fill handle is hidden, header borders do not
  resize and selected headers do not drag-move; *Fill down*, *Width* and *Move* on the toolbar
  do the same jobs. A touch version of each is possible later; none was worth a gesture that
  collides with scrolling.
- **The action bar** under the grid carries edit, range mode, undo, redo, copy, paste, add row and
  the selection's context menu, each icon with its name under it — a touch screen shows no tooltips.
- **The context menu gained Cut, Copy and Paste**, through the system clipboard, on desktop too: on
  touch there is no other route to them, and Excel's menu has them first.
- **Inputs are 16 px** in the touch layout. Below that, iOS zooms the whole page into a field when
  it gets focus.
- **A phone opens a tab, not a split**, whatever `Open the spreadsheet in` says.

The Node built-ins rule (`no-nodejs-modules`) now applies, because the manifest says mobile. The
plugin itself never imported one; the tests do, and run only in Node, so the rule is off for
`tests/` in `eslint.config.mjs`.

## 25. Formulas have values, not only numbers

**Design:** D2 and decision 21 describe formulas as arithmetic over cells, which is what the first
release needed.

**Built:** a value is a number, text, a boolean, empty or an error. Comparisons (`= <> < <= > >=`),
`&`, `IF`, `IFERROR`, `AND`, `OR`, `NOT` and the conditional aggregates need that, and text has to
survive the trip through the note.

- **Text results are written as plain cell text.** `IF(C2>2,"many","few")` stores `many %%=…%%`,
  which reads correctly without the plugin. A line break becomes a space and `%%` becomes `% %`,
  because either would break the table or the comment; a pipe is left to the serializer, which
  already escapes it.
- **A text value in arithmetic is `#VALUE!`, not 0.** Excel coerces `"12"` silently; in a note a
  stray word in a sum is nearly always a mistake, and a visible error is worth the difference.
- **A missing third argument of `IF` gives an empty cell.** Excel gives `FALSE`, which is noise in
  a note. Everything else follows Excel, because the XLSX export hands this same text to it.
- **Criteria follow Excel's rules**: `">100"`, `"*desk*"`, `"<>"`, an empty string for empty cells,
  and text matched without case. Matching is by value, so a number cell matches `"100"`.
- **The dependency graph is unchanged.** `IF` evaluates only the branch it takes (so
  `IF(C2>0, 1/C2, 0)` is safe), but both branches still contribute edges, and an edge that does not
  run cannot cause a cycle — the sort is over references, not over evaluation.
- **`TRUE` and `FALSE` work with and without parentheses**, as in Excel.

## 26. A formula is written by pointing at the cells

**Design:** §5 and §9 describe the editor as a text field over the cell, with the grid out of the
way while it is open.

**Built:** when the text starts with `=` — not `==`, which is Obsidian's highlight — a mousedown on
a grid cell writes that cell's reference at the caret instead of committing the edit, and dragging
writes `B2:C4`.

- **`preventDefault` on mousedown is the whole trick.** It is the blur that commits the editor, so
  a pick that let the browser move focus would commit a half-typed formula. The editor therefore
  keeps focus and the caret stays where the reference was written.
- **A reference immediately before the caret is replaced, not appended.** Clicking B2 when the
  caret sits after `B3` changes `B3` into `B2`, which is what the click means.
- **Typing ends the pick.** An `input` event clears it, so the next click starts a new reference
  rather than rewriting the last one.
- **The pick is shown as a dashed outline, not as a selection.** Moving the real selection while an
  editor is open would fire `onSelectionChange` for a cell nobody selected and pull the ribbon and
  the formula bar along with it. `is-point-preview` is a class on the cells, like the fill preview.
- **Only in the grid, not the formula bar.** The formula bar lives in `GridView` and owns its own
  focus; pointing from there is a second piece of work, not a variant of this one.
- **Not on touch.** There is no hover and no mousedown; a tap that picked a cell would fight the
  tap that edits one.

## 27. The function list lives in the editor's suggestion popup

**Design:** §9 has one suggestion popup for `[[` links, `#` tags and the values already used in a
column, and says nothing about functions.

**Built:** a fourth source in the same popup, offered only inside a formula.

- **It is the same popup, not a second one.** Two keyboard handlers competing for Enter is the bug
  the popup exists to avoid (`CellSuggest` asks first, always). A second popup would reintroduce it.
- **Only where a name can start.** The caret must be at the start of a word, inside a formula —
  `=` without the doubles, since `==` is Obsidian's highlight — and outside a string literal, where
  a word is text and not a call.
- **The list is documentation, not only completion.** Each row is the name, its arguments and one
  line about what it does, because the formula language now has twenty-three functions and no one
  remembers the argument order of `AVERAGEIFS`. Two lines, monospace signature, muted description.
- **`FORMULA_FUNCTIONS` is checked against `FUNCTIONS` by a test.** A name that the parser rejects
  must never be offered, which is the one way this list can go quietly wrong.
- **Picking writes `NAME(` and puts the caret inside**, so the next keystroke is the first argument;
  a constant such as `TRUE` gets `TRUE()` and the caret between the parentheses.
- **The typed letters are tinted, the rest is not.** A list that filters on two letters and does not
  show which two is a guessing game once the names are long.

## 28. A note that changes outside the grid is recalculated in the background

**Design:** decision 21 accepts that a formula cell stores its last value as literal text, which
means the note is correct without the plugin and *stale* with it, until something recalculates.
§13 recalculates when the grid opens and after every write. That leaves the case the whole design
worries about: a change delivered by Obsidian Sync, or made by another plugin, while no grid is
open. The number is then wrong in a way nothing announces.

**Built:** `FormulaWatcher` (`src/file/FormulaWatcher.ts`), no button anywhere.

- **It listens to `vault.on("modify")`**, debounced per path at 1.2 s, because one save from Sync
  arrives as a burst of events.
- **Only a note that contains `%%=` is opened.** The check is one `includes` on the cached text;
  everything else stops there.
- **Only a value that changed is written.** `recalculate` reports what it rewrote and the table is
  serialized back only then — through `Writer.reformatAll`, which already skips a table whose hash
  is unchanged, so a note that was right is never touched.
- **A note that is open is skipped**, whether in an editor — whose buffer the vault write would
  race and lose — or in a grid, which has its own conflict handling and recalcs on open. This is the
  one rule that matters: a background write must never compete with a person.
- **One sweep at startup**, 4 s after the workspace is ready, over notes edited in the last 45 days,
  in chunks of 20 with a pause. The edits that matter most — a phone's changes arriving while the
  desktop was closed — are exactly the ones no event announces.
- **A table it had to write comes back in the configured layout** (aligned or compact), because the
  value cannot be replaced without re-serializing the table. `compact` keeps that diff to the line
  that changed.
- **A failure is silent** by design: a note being written by something else at that instant is not
  worth a notice, and the next modify event schedules another attempt.
- **The setting exists** (`Recalculate when a note changes`, on) because a vault under Git or Sync
  may prefer its numbers to move only while somebody is looking. The watcher checks it at every
  step rather than at registration, so turning it off takes effect at once.

## 29. A file is merged into a table by a key, and nothing is deleted by default

**Design:** §14 covers importing a file as a new table or into the grid at the active cell. Paste
over a table was the only way to refresh one, and it loses the cells the file does not carry.

**Built:** `src/feature/merge.ts` — a plan, then an apply — behind a dialog that states the
consequences in numbers.

- **Matching is by a value, not by position.** A key column of the table is matched against the same
  column of the file (by header name, or by position if asked), so a sorted or padded export is not
  a requirement.
- **Columns are matched by header name by default.** An export that reordered its columns still
  updates the right cells; an export with a new column adds it when asked, and is ignored otherwise.
- **Removing is opt-in**, because a row missing from an export is usually news — a discontinued
  product, a cancelled order — not an instruction to delete it. When it is asked for, the rows go
  through `deleteRows` plus `adjustFormulaRefs`, so a formula elsewhere keeps pointing at the right
  cells and the row heights follow their rows.
- **A repeated key is reported, not merged.** Two rows with one key would make the merge ambiguous;
  the first is updated and the dialog says how many were left alone.
- **The plan carries its own `removeMissing`.** The first version read the flag from the options in
  `planMerge` and forgot it in `applyMerge`, and a test with the option off deleted rows. A plan that
  can be applied without knowing what it was planned for is a loaded gun.
- **Nothing is written until Merge is pressed**, and the dialog shows updated / added / removed /
  new columns with every change of a setting. The merge is one undo step in the grid.
- **A file with no header, no data or no key column is refused with the reason**, not merged badly.

## 30. The tables of a note are tabs under the grid

**Design:** §11 puts a picker and a switch into the formula bar, and the first release shipped the
switch as a `<select>` there — a dropdown labelled "Table 2: Item, Owner, Due".

**Built:** the dropdown is gone; the tables are tabs at the bottom of the view, where a spreadsheet
puts them.

- **The label is the table's own first headers.** "Table 2" identifies a table only to whoever
  counted the tables; `Item, Qty` is what the person recognises. The index survives in the tooltip,
  because that is what the anchor and the picker use.
- **Nothing is stored.** The strip is rebuilt from the note every time it is needed — `scanTables`
  on the current text. There is no list of tab names, no order to keep in sync, and deleting a table
  in the note removes its tab. That is the whole point of a note-first design.
- **One table means no strip.** A single-table note should not pay for a feature it cannot use.
- **Switching is the existing path.** A tab calls `switchTable`, which is what the dropdown called:
  commit, save or refuse, then adopt the region. The only change is who asks.
- **Buttons, not a native tab widget.** They are real `<button role="tab">` elements with an
  `aria-selected` state, so the strip reads to a screen reader, and their geometry is reset
  explicitly — Obsidian's `button` rule fixes a 30 px height and centred text, which turns a tab
  into a pill.

## 31. A note is a workbook; its tables are numbered from the top

**Design:** nothing. The first seven releases treat a table as the unit, and a note with several of
them as several unrelated tables.

**Built:** `Table2!B3` and `Table2!C2:C9` read another table of the same note, and
`recalculateWorkbook` runs the tables in document order until nothing changes (decision: four passes,
which settles any realistic chain).

- **A number, not a name.** The alternative was the heading above the table, and it fails the way this
  vault actually looks: many tables have no heading, and several share one. A number always exists and
  can never be ambiguous. The cost is that inserting a table renumbers the ones below it, which is the
  deal accepted in exchange.
- **The plugin follows what it can see.** `FormulaWatcher` remembers the tables of each note (headers
  and height, in memory, nothing stored) and, when one appears or disappears above another, rewrites
  `TableN!` in that note's formulas through `shiftTableRefs`. A note open in an editor is not rewritten
  — that would race the caret — so the plugin says what happened and where.
- **Nothing is written into the note but the numbers.** A reference is text inside the formula comment,
  so a note opened elsewhere still reads `37 140` and, beside it, `Table2!B3` as prose.
- **A reference to a missing table is `#REF!` with the number in the message**, and `Budget!B2` — a
  name that is not a table number — is `#NAME?` that says to use `Table1, Table2, …`.
- **Cross-table dependencies are ordered by the workbook, not by the cell sort**, because the sort is
  per table. Inside one table a cycle still shows `#CYCLE!`; a cycle that runs through two tables
  settles on whatever the last pass wrote, and that limit is written down rather than hidden.
- **The XLSX export of one table carries the value only.** `Table2!B3` has no Excel equivalent there:
  a sheet-qualified reference needs a sheet the file does not have. Exporting the whole note fixes
  that — decision 36.

## 32. The pivot was a panel

**Design:** §12 covers quick calculations and the status bar. Grouping rows was not in scope.

**Built:** a pivot panel — group by a column, aggregate another, live preview — and one button that
writes the result into the grid as a plain Markdown table.

- **A view, not a generated table.** A pivot table that refreshes itself has to know which rows and
  which settings produced it, and knowing that means metadata in the note. The panel therefore
  recomputes from the open table every time it is shown, and the table it can write is a snapshot,
  with the notice saying so.
- **The panels picks sensible columns on open.** Grouping a table by its unique-per-row column, or
  summing a column of names, produces a perfectly formatted nothing — the first version did exactly
  that. Grouping now prefers text with a handful of repeated values; the value is the column with the
  most numbers.
- **Labels are labels.** `[[Carla]]`, `**Done**` and `%%=…%%` are stripped before grouping, so a
  group is called "Carla" and not "[[Carla]]".
- **Numbers line up.** Right-aligned, tabular figures, a rule above the total, a caption line that
  says how many rows were grouped and how many were left out because they had no value or were not a
  number. The total row appears only when there is more than one group.
- **A skipped count is a fact, not a silent loss.** "7 not a number" is on screen next to the
  preview, because a sum that quietly ignores cells is worse than one that says it did.
- **Same shape on a phone.** The dialog is full width at 390 px, the table scrolls if it must, and
  the three buttons wrap instead of hyphenating.

## 33. The pivot is a temporary, read-only view of the note's tables

**Design:** decision 32 shipped a dialog with a live preview and an *Insert as a table* button.

**Built:** the dialog is gone. A pivot is a leaf of its own — a real grid, read-only, belonging to no
note — opened from the table it reads, and closed when it is no longer wanted.

- **Several tables, not a part of one.** A note here is a workbook, and the case that matters is a
  month per table (or a site per table): rows are appended and columns matched **by header**, so a
  table whose columns are in another order still lines up. A column only some tables have stays and
  is reported, never silently dropped.
- **Read-only at the single funnel.** `GridHost` takes `readOnly`, which returns from `mutate()` and
  refuses `beginEdit()`. There is no second path into the model, so "temporary view" is enforced in
  the same place every other change goes through.
- **No note, no metadata, nothing to regenerate.** The view is built from the note every time it
  opens; the table numbers are the note's own order; closing it leaves nothing. That is why there is
  no *Insert as a table* any more — a snapshot in the note would be a copy nothing can refresh, and
  the point of this view is that it is always current.
- **Opening on something meaningful.** The first table is preselected and the group/value columns come
  from `suggestGroupColumn`/`suggestValueColumn` — text with a handful of repeated values for
  grouping, the column with the most numbers for the value.
- **A split, not a tab, unless it is a phone.** Half the value is seeing the source next to the
  result; a 390 px screen has no room for that, so there it takes the whole leaf.

## 34. A lookup joins one column in, and only in the view

**Design:** decision 33 makes the pivot a read-only view over one note's tables, consolidated by
header.

**Built:** `withLookup` — a key column of the data, a key column of another table, one column brought
over — applied to the in-memory model before the pivot runs.

- **A copy, never a write.** The join happens on a fresh model for the view; neither table in the note
  is touched, and closing the leaf discards it.
- **Keys compare like headers**: trimmed, no case, no emphasis. `a-1` finds `A-1`.
- **A repeated key is counted, not silently resolved.** Two suppliers for one code would make a report
  wrong in a way nobody notices; the first wins and the bar says how many were repeated, next to how
  many rows found no key at all.
- **The brought column is a column like any other**: it appears in the group and value pickers as
  `Kind (lookup)`, so a pivot by something the data does not contain is one select away.
- **The bar is a row of selects, not a dialog.** The lookup is one visible row — `Lookup / match /
  with / bring` — because a second modal would be the third way of doing the same thing.


## 35. A formula typed in one table may point at another

**Design:** decision 26 makes a click in the grid write a reference into the formula being typed;
decision 31 makes `Table2!B3` read another table of the note. The two did not meet. A formula typed
in the cell editor died the moment a sheet tab was clicked, and the formula bar — the other place a
formula is typed — had neither the function list nor pointing.

**Built:** the draft, the bracket and the reference.

- **Enter closes what the formula still has open** (`closeUnbalanced`). Pointing a range into
  `=SUM(` leaves `=SUM(B2:B5`, and the bracket is not a keystroke anybody types. Quotes are honoured,
  a balanced formula and a text that is not a formula come back unchanged.
- **The bar carries the same suggestion list as the cell editor**, with one difference: an empty
  query lists nothing. Browsing every function is fine under a cell, but in the bar the list hangs
  over the first rows of the grid — which is exactly where the first reference gets pointed. `=SU`
  still offers `SUM`; `=SUM(` offers nothing, and the next click is the grid's.
- **A formula survives a sheet switch.** `GridHost.detachFormulaEdit` takes it out of the cell
  editor without writing it, and the bar holds it. A tab click does not blur the bar (`preventDefault`
  on `mousedown`), because the blur is what used to commit.
- **Pointing works from the bar**, not only from the cell editor: the grid reports the clicked cell
  through a `ReferenceSink`, and the bar's sink writes `Table2!B2:B4` when the formula belongs to
  another table. The prefix names the table of the **clicked** cell, not the one holding the formula
  — pointing in Table 2 from a formula in Table 1 reads `Table2!`, which is what the note needs.
- **The draft lands in the table it was typed in.** Enter, Tab, a blur, or a switch to that table all
  write it there. When the grid is showing a sibling, that means switching back first: the grid has
  one write path and it is the model on screen, and a second one that reached into another table's
  region would be the kind of parallel writer §13.1 exists to prevent.
- **A non-formula draft still commits on a switch.** Only `=…` is carried across tables; plain text
  belongs in its cell and lands there, as before.

## 36. The Excel export is a workbook, and it opens on plain text

**Design:** §14 covers exporting the open table, and decision 31 already let a note be a workbook of
numbered tables. The two met only in the grid: `Table2!B3` was live on screen and dead in the file.

**Built:** two changes in the export dialog, both about what a person gets rather than what the note
stores.

- **Plain text is the default cell content.** Markdown is the note's format, not a spreadsheet's:
  `**1 250**`, `[[Project|the project]]` and `` `code` `` land in Excel as what the grid shows. `Raw
  Markdown` stays one dropdown away for the round trip back.
- **"All tables of the note" makes one sheet per table.** The option appears only when the note has
  more than one table, and it starts on, because a note with several tables is a workbook already.
- **A sheet is named for a person, a reference for the note.** The heading above the table is the
  name — that is what the person calls it — then its own first headers, which is how the sheet tabs
  under the grid are labelled, and `Table3` only for a table with neither. Formulas still say
  `Table3`, because a note can only store what it can see (decision 31), so the export keeps a map
  from the number to the name rather than reusing the number as the name.
- **Two sheets never share a name.** Excel compares them case-insensitively and refuses a duplicate,
  and headings repeat: the same heading over two tables, or two long headings that clean up to the
  same 31 characters. A name is cleaned of `[]:*?/\`, bounded, and given a counter — `Budget 2` —
  and the reference map is built from the *final* names, so a formula can never point at a sheet that
  was renamed to resolve a clash.
- **A cross-table formula becomes a real cross-sheet formula.** `Table2!B3` is exported as
  `'Budget'!B3`, quoted the way Excel quotes sheet names, with the cached value beside it and
  `fullCalcOnLoad`, so the workbook is correct in a viewer that never recalculates and live in one
  that does.
- **A reference to a table that is not in the file stays its value.** One sheet cannot point at
  another sheet that is not there, and a `<f>` aimed at a missing sheet makes Excel refuse the whole
  workbook — so the display value is written instead, which is what decision 31's single-table export
  already did.
- **The open table is exported from the grid, the rest from the note.** Unsaved edits are what the
  person is looking at; the sibling tables are read as the note has them, which is also the only
  version that exists for them.
- **Sheet names are made safe and unique.** Excel rejects `[]:*?/\`, cuts past 31 characters and
  refuses a case-insensitive duplicate, so a name is cleaned, bounded, and given a counter when it
  collides — `Table1 2`. The exported names are the same set the formula translation is checked
  against, so a reference can never be written to a sheet that was renamed away.
- **What it does not do.** Per-table column widths, row heights and frozen panes carry over for the
  open table only: they live in the sidecar under a key that names the table, and the sibling tables
  are not open. The workbook is a snapshot of a note, not a second place to edit it.

## 37. Conditional formatting is a comment in the cell it starts in

**Design:** §14 has no conditional formatting. It arrived with the rest of the Excel furniture: a
person with a column of amounts wants the ones above a number to stand out, and doing it by hand is
the thing a spreadsheet exists to avoid.

**Built:** a rule per range, stored where every other piece of logic in this plugin is stored — in a
comment inside the note.

- **The rule sits in the first cell of its range**, as `%%cf F2:F9 > 1000 bold%%`; a rule for one cell
  says `%%cf > 1000 bold%%` and governs the cell it is written in. Obsidian hides the comment, the
  source stays readable, and a note with forty matching cells carries one rule rather than forty.
- **The format is written into the cells it matches**, as the same inline Markdown a person would
  type: `**1 200**`, `*…*`, `~~…~~`, `` `…` ``, `==…==`. That is the formula rule again — the comment
  holds the logic, the cell holds the result — so a note read without the plugin still shows it.
- **The pass is idempotent and runs after everything.** Matching adds the mark, no longer matching
  removes it (and only that mark: an italic cell keeps its italic under a bold rule). It runs after
  every change, on open, and in the background recalculation, so a value edited on a phone is
  formatted by the time the note is read.
- **A cell the rule cannot judge is not a "no".** `> 1000` over a column that also holds `Done` must
  not take the bold off `Done`; the numeric operators skip non-numbers entirely.
- **A rule and a formula share a cell**, because the cell holding the total is the natural place for
  the rule over the column. The rule is written first and the formula last: `parseFormulaCell` only
  recognises a formula whose comment ends the cell, so the order is not cosmetic. `display` strips
  rule comments, which is why the grid shows the number and not the comment.
- **The Excel export carries it as conditional formatting** (a `dxf` per format, `<cfRule
  type="expression">` per rule), not as the bold it happened to produce at export time — so editing a
  cell in Excel re-evaluates the rule there.
- **What it does not do.** One rule per range: overlapping rules apply in cell order, and there is no
  priority, no colour, and no rule on a formula's *expression* rather than its value.

## 38. One switch for what the plugin offers

**Design:** three levels, asked for in so many words: plain Markdown only, Markdown and formulas,
everything.

**Built:** `features` in the settings — `markdown`, `formulas`, `all`.

- **It hides UI, it does not rewrite notes.** With formulas off, `Calculate` disappears from the
  ribbon; with conditional formatting off, the `Conditional` action disappears. Every `%%=…%%` and
  `%%cf…%%` stays exactly where it is, so switching back restores the feature and its rules.
- **Visualisations stay in every mode.** The pivot, the statistics and the charts only read a table;
  none of them writes a formula, so a Markdown-only vault keeps them.
- **The background recalculation respects it.** In `markdown` mode the watcher does not touch a note
  at all — a background write nobody asked for is worse than a stale number in a mode that has no
  formulas.
- **The ribbon is built from the setting**, so a change has to reach the views that are already open:
  the settings tab calls `refreshOpenGrids()`.

## 39. A rule may be a formula, and a reference past the end is #REF!

**Design:** conditional formatting shipped with comparisons only (decision 37), which is the smaller
half of what a person means by it: Excel's own dialog has "use a formula to determine which cells to
format", and that is where the useful rules live — a running total, a row that is overdue, a cell
that disagrees with another column. The same session turned up the other half of the story: a
reference to a row a table does not have read as a silent zero, which is how an off-by-one in a
hand-written `SUM(Table2!B20;…)` survived a look.

**Built:** two changes, one in each direction.

- **`if` is the operator, the expression is whatever follows it.** `%%cf B2:B4 if SUM($B$2:B2)>1500
  bold%%`, or `%%cf if B2>10 bold%%` for one cell. The expression is ordinary formula syntax — every
  function the plugin knows, comparisons, text, cross-table references — and it is evaluated per
  cell with the range's first cell as the origin, so `B2` walks down the column and `$B$2` does not.
  That is Excel's own model, which is why the export needs no translation beyond the separator.
- **The value is the expression, so the comment keeps it verbatim.** Only the last token of the rule
  is the format; quotes and spaces inside the expression survive the round trip.
- **A rule that cannot be evaluated leaves the cell alone.** A typo in the expression is not a "no":
  nothing is added and nothing is removed, so a broken rule never quietly strips a mark.
- **Excel gets the expression as it stands** (`AND(B2>1000,C2<>"x")`), and a rule whose expression is
  not Excel syntax is dropped from the file rather than written as a `<f>` that breaks it.
- **A cross-table reference past the last row or column is `#REF!`**, with the number in the message
  (`Table2 has no B20 — it ends at B11`). A reference to an empty cell *inside* a table is still 0,
  as in Excel; a range that runs past the end (`Table1!A1:A99`) is clipped, not an error, because
  that is how a growing column is written.
- **What it does not do.** The expression sees one table (plus whatever the workbook pass hands it),
  not the whole note in every code path; there is still one rule per range and no priority list.

## 40. The rule dialog shows what is there and can point at cells

**Design:** decision 39 made a rule powerful enough to be worth writing — and that is exactly when a
person needs to see it. A rule lives in a comment in a cell, which is good for the note and bad for
reviewing: nothing on screen says which rules a table carries, and a formula condition was typed
into a field with no suggestions and no way to click a cell.

**Built:** three things in one dialog.

- **Every rule of the table is listed**, with its range (`F2:K9`), its condition (`> 1000`, or the
  expression itself), its format, and the cell holding the comment. *Show* jumps to that cell;
  *Remove* deletes just that rule and leaves the cell's value and other comments alone.
- **The formula field suggests like the formula bar** — function names with their arguments, the
  values already in the column, `[[links` and `#tags` — because it is the same `CellSuggest`.
- **The panel floats instead of blocking.** A modal covers the grid with a backdrop, and a formula
  condition is written by pointing at cells; so the container and backdrop stop taking pointer
  events and the dialog sits in the corner. The grid stays visible and clickable, and a click lands
  its address in the field through the same `ReferenceSink` the formula bar uses.
- **The sink reports `=` in front of the field's text.** The host only points at cells while it is
  typing a formula, and a rule's expression may legitimately be written without the `=`. While the
  *matches the formula* condition is chosen, the field is a formula box and a click is a reference.
- **What it does not do.** No editing of an existing rule in place (change the value and write a new
  one), no priority list between rules, and no per-rule enable/disable.

## 41. A workbook is imported a sheet at a time

**Design:** the import read the first worksheet and said nothing about the rest. A workbook is
often a dozen tabs of which one is meant, and "import the file" turning into "import a twelfth of
it" is the kind of quiet wrong answer a note never recovers from. The same dialog has to ask about
formulas, because that is the other thing the reader knows and the note cannot guess.

**Built:**

- `readXlsxWorkbook` reads every worksheet — name, `hidden`/`veryHidden`, and the formula stored in
  each cell — and `readXlsx` is now its first-sheet wrapper. Chart, dialog and macro sheets are
  skipped: they have no grid.
- `SheetImportModal` lists the sheets with a checkbox each, their size and their formula count. A
  hidden sheet starts unchecked, an empty one cannot be picked at all, and the footer says what
  the current choice comes to: sheets, rows, formulas, and how many of those the grid can keep.
- The dialog appears only when there is something to decide: one sheet with no formulas is the
  file as it has always been read.
- Importing into the note writes one table per sheet, in workbook order, with `### Name` above each
  (the heading is what `sheetLabel` exports as the sheet name, so the names survive a round trip).
  The `TableN` of each new table is computed from the tables above the cursor, so a cross-sheet
  formula in one of them names the right sibling.
- Importing into the grid, or merging, takes one sheet: those write into an existing table.

**What it does not do.** No column widths, styles, colours, merged cells or hidden rows; a sheet
whose part is missing from the package is skipped rather than guessed at.

## 42. A formula comes over only when the grid can evaluate it

**Design:** a formula the grid cannot compute is worse than a number. It reads `#NAME?` or
`#REF!` in the note while the note claims to hold what Excel had, and nothing on screen says which
part was lost. So the importer translates what it can prove and keeps Excel's cached value for the
rest, and the dialog says how many of each before anything is written.

**Built:**

- `src/feature/importFormula.ts` translates one formula: A1 references and ranges, Excel's
  operators, `;` separators, and the functions `formula.ts` actually has (`isGridFunction`). The
  result is checked with the real parser (`formulaProblem`) before it is accepted.
- A reference outside the imported rectangle is refused, because the table has no cell there.
- `'Q1 data'!B2` becomes `Table2!B2` when that sheet is part of the same import; otherwise the
  value stays. A paste at a cell other than A1 shifts the relative references with it.
- Excel stores a filled column once and the rest as "shared, `si=0`"; those followers are expanded
  by shifting the master's references, or a whole column of formulas would arrive as one formula.
- `values` mode drops every formula and keeps only values. The cell is written as
  `value %%=expr%%`, so the note reads correctly before the first recalculation and stays readable
  where the plugin is not installed.

**What it does not do.** Array and data-table formulas keep their value. Structured references
(`Table1[Qty]`), percent literals, error constants and external links are refused. `TODAY`/`NOW`
do not exist yet.

## 43. Lookups are XLOOKUP, INDEX and MATCH — VLOOKUP is translated on the way in

**Design:** lookup is the one thing an imported sheet needs that the grid did not have, and
VLOOKUP is the wrong primitive to add: it counts columns by position, so the first inserted column
silently changes the answer. XLOOKUP says what it means (a key range and a result range), INDEX
and MATCH cover the cases that want a position. Adding VLOOKUP as a function would also mean two
lookup semantics in one evaluator, which is how they drift apart.

**Built:**

- `XLOOKUP(lookup, keys, results, [ifNotFound])`, `INDEX(range, row, [column])`,
  `MATCH(lookup, range, [0])`, and `#N/A` as a real error code — the honest answer to "not found",
  and one `IFERROR` already knows how to catch. Comparison is Excel's: case-insensitive text,
  numbers with numbers, a blank matching zero.
- `MATCH` is exact only. An approximate match needs a sorted range and Excel's tie-break, and a
  note that says a value is "near this one" is a wrong answer nobody notices.
- The import rewrites `VLOOKUP(k, block, n, FALSE)` to `XLOOKUP(k, block col 1, block col n)` while
  the block's columns are still known; `HLOOKUP` the same with rows. Only an exact lookup with a
  literal column number is translated.
- Export writes `_xlfn.XLOOKUP`, which is how Excel stores a function newer than its file format.

**What it does not do.** No approximate match, no wildcard mode, no array results (`XLOOKUP`
returns one cell), no `INDEX` with a row or column of 0.

## 44. A date is text in the note and a number in a formula

**Design:** Excel has no date type — a date is a serial number with a style. A note that stores
`46096` gives a person nothing, and a note that stores only `2026-03-15` makes `B2-A2` meaningless.
So the cell holds a date a person reads, and the formula reads it back as the serial it was.

**Built:**

- `xl/styles.xml` decides which cell styles are dates: the built-in formats (14–22, 45–47) and any
  custom format whose code still has a `y`, `m`, `d`, `h` or `s` once quoted literals and bracket
  sections are removed. A date-styled cell is read as `YYYY-MM-DD`, with ` HH:MM` when the serial
  has a time of day.
- `formula.ts` classifies a cell whose text is an ISO date as a number — `serialFromIsoDate` — so
  subtraction gives days and comparisons work. Only the formula layer does this: sorting and the
  series filler keep reading dates as dates, which is why this is not in `parseNumber`.
- `isoFromSerial` and `serialFromIsoDate` round-trip through Excel's 1900 system, including the
  time of day.

**What it does not do.** A formula whose *result* is a date still displays as a serial; there is no
result formatting yet, so `=TODAY()` and `=A2+30` read as numbers. Date literals inside criteria
strings (`">2026-01-01"`) compare as text.

## 45. A date result is a marker in the cell, not a guess

**Design:** decision 44 left one hole: `=A2+30` computed a serial and *showed* it. Excel solves this
with a cell format, and a note has no format table — but it does have cell comments, and the grid
already keeps a conditional rule in one (`%%cf …%%`, decision 37). So the date is a marker:
`2026-03-15 %%date%% %%=A2+30%%`.

**Built:**

- One marker decides the display, and it is exactly one `%%` pair. The formula stays the last
  comment, and `parseFormulaCell` now strips the marker from the display the way it strips a rule,
  so the cell reads `2026-03-15`.
- Three things ask for it: the marker itself; `TODAY()` and `NOW()`, whose result cannot mean
  anything else; and a cell that already shows a date, which keeps doing so for as long as the
  number stays within a century of it. The last rule is what makes an imported workbook survive its
  first recalculation, and the century window is what keeps `=B2-A2` at 14 days instead of
  1900-01-14.
- `withMarkerComments` rebuilds a formula cell with the comments it carried. Without it a
  recalculation silently dropped them — which it had been doing to conditional rules as well.
- **Show as date** sits in Calculate → Numbers and toggles the marker over the selection; it
  changes what the cell shows, never what it holds.
- `TODAY()` and `NOW()` are evaluated in the machine's own calendar, as Excel does.

**What it does not do.** No general number formats (currency, percent) as markers — those rewrite
the value, and a formula cell is the wrong place to rewrite a value. No time zone handling, no
`DATE()` constructor yet.

## 46. Ctrl+click selects several ranges, and a copy marks them

**Design:** §11's key list has one range and one clipboard block. Excel's Ctrl+click is how a
person copies two rows that are not neighbours, and filtering made that need visible: *copy the
three rows I picked, not the two in between*. Nothing here changes the note.

**Built:**

- `Selection` grew `extra: Rect[]`; `rect` stays the primary range, so typing, the formula bar and
  every single-range action still act on it. A plain click or any arrow key drops the extras.
- Ctrl+click and Ctrl+drag on cells, row headers and column headers add a range instead of
  replacing the selection. Ctrl+clicking the same range again moves it to primary rather than
  adding it twice. Ctrl+click on a link cell now selects it; following a link moved to Alt+click.
- `areasBlock` (`feature/clipboard.ts`): ranges that share their columns are stacked in row order
  (rows picked one by one), ranges that share their rows are joined in column order (columns
  picked one by one), and ranges of any other shape follow in the order they were added. The rows
  a filter hides are dropped from every range, as before.
- Cut and Delete clear only the visible cells of every range; Format applies to all of them, and
  the status bar and Calculate total all of them.
- After a copy, a dashed green frame stays around each range until the next edit, another copy or
  Escape. It is a static frame rather than Excel's marching ants, and it is drawn from row and
  cell offsets so a frozen header cannot pull it out of place.

**What it does not do.** No toggle-off (Ctrl+click on a selected range only makes it primary), and
no paste back into the same multi-range shape: the clipboard still carries one block, and a paste
fills a contiguous rectangle. Overlapping ranges count their shared cells twice, exactly as they
appear twice in the block.

## 47. The parser reads numbers in the locale the writer formats with

The writer has always formatted results with `numberLocale` (`GridHost.formatValue` →
`formatNumber`), while the parser never saw it. In a comma-grouping locale that made the plugin
disagree with itself: `2500` was written as `2,500` and read back as 2.5, so
`1,000 + 2,000 - 500` summed to `-497` with no error shown (issue #22). The locale now reaches
`parseNumber` through `NumberParseOptions.locale`, and `numberOptions(settings)` is the single
place that builds the pair — a caller cannot thread one without the other.

With a single separator in the text the locale decides: when the mark is the one it groups with and
frames exactly a thousands group (1–3 digits before, no leading zero), it is grouping — `1,234` is
1234 in `en-US`, `1.234` is 1234 in `de-DE`, `2 500` is 2500 in `cs-CZ`. Otherwise the lone mark is
a decimal, even when it is the other mark than the locale's (`1.5` in `cs-CZ`, `1,5` in `en-US`),
and with no locale hint it stays a decimal the way it always did. Two marks mean the rightmost is
the decimal one. `en-IN` pairs are accepted for commas (`12,34,567`), because that locale writes
them. The grouping-shape check from decision 10 still runs afterwards, so no branch can turn
`07.07.2026` into a number.

## 48. A stored number carries no thousands separators

Half of issue #22 was the writer: every integer result was formatted with grouping, which made the
stored text depend on the locale and gave the parser a form it had to guess back.
`formatStoredNumber` — the formatter every cell write goes through — turns grouping off, and
`formatNumber` keeps it for display only (status bar, dialogs). `2500` and `1234,56` read the same
wherever the note is opened, so the setting that remains, `Number locale`, is only about the
decimal mark.

The `Decimal separator` setting went with it. Once results are ungrouped its only job was to
disagree with the locale about a single mark, and that disagreement was the bug. A human who wants
a readable grouped table still has **Format numbers → Group thousands**, which is explicit and
writes the separators into the text; the parser reads them back through the locale. The cost is
readability for large numbers in the raw note — the deliberate trade for data that does not depend
on the machine.

## 49. Thousands grouping in the grid is a display setting

Decision 48 keeps the note free of grouping, which costs readability for large numbers in the raw
table. The grid can put it back without touching the model: `groupForDisplay` rewrites a cell's
visible number before it is painted or rendered, and **Group thousands in the grid** is off by
default, so the grid never shows a value the note does not contain unless somebody asks for it.
Editing, copying, formulas and conditional formatting still read the raw cell; only the painted
text is grouped, and the render cache is keyed by that text so the toggle repaints correctly.

Only plain numbers are rewritten. Percentages, currency, dates, code spans, text and values that
are already grouped (`1,234`) would change meaning or be grouped twice, so they stay as written.
The display follows the locale's decimal mark; a number typed with the other mark is left alone
rather than re-read.

## 50. The table carries no number format; the panel remembers its own

`TableLayout.decimals` looked cosmetic but was not: it was seeded from `Decimal places` when a
table was first opened, persisted, and never updated, while `GridHost` wrote calculated values with
it. After the setting changed, the grid and the background watcher could write the same formula with
different precision, and **Format numbers** showed a value unrelated to the settings. The field is
gone; `defaultDecimals` is the single source for every write.

The panel's own last values are a different kind of state. Style, decimals, grouping and currency
are remembered in plugin data (`numberFormatDefaults`) because they say how the human last chose to
format, not what a cell means. Losing them costs a few keystrokes; losing a format stored in the
note would let the same text mean something else. On first use the panel seeds its decimals from
`Decimal places`, and currency is shown only for the currency style, where it has an effect.

## 51. Stored results can opt into the configured format, off by default

Decision 48 keeps the note free of thousands separators for a good reason: `2,500` is 2500 in
`ja-JP` and 2.5 in `de-DE`. A user with one fixed locale may nevertheless want the note — the
artifact read by other tools — to look like the table, so `Store formula results with the number
format` writes the configured format into the cell as a whole: grouping and the fixed decimal
places, including trailing zeros (`2,500.00` at two places, `2,500` at zero).

The option is off by default and applies only to formula results, not to pivot output or a computed
column. It applies only with an explicit `Number locale`; an empty locale would make the note depend
on the machine that wrote it, which is the dependency decision 48 exists to avoid. Turning it on
sets `forceFormat` in `recalculate`, so an existing display that already reads as the same number is
rewritten once; turning it off leaves already formatted text alone until the value changes, because
the guard against locale ping-pong is back on.

The rewrite is limited to plain number displays. A hand-typed `50%`, `€ 5` or `(1 234,50)` keeps its
display when the value did not change: a number formatter cannot reproduce that decoration, and
stripping it silently would change what the cell says.

## 52. Format numbers rewrites a formula's display, not its expression

`Format numbers` used to skip every cell containing `%%`, which left Flatten as the only way to put
a formatted result into the note — and Flatten drops the formula. It now parses the cell into its
display and expression, formats only the display, and rebuilds the cell with `withMarkerComments`,
so the formula, a conditional rule and a date marker survive. A date marker is left alone: turning
`2026-03-15` into a currency is not a number format.

The formatted number is the value the expression computes, not the text it last stored (#26): the
stored display can be stale, or rounded away by the global Decimal places setting — `0.5928` stored
as `1` would format to `100.00%`, and the next recalculation would read that back as 1.0 and put the
`1` back, so the per-cell format could never stick. Evaluating the expression gives the panel the real
value to format. A formula that does not evaluate to a number (text, error, a cycle) is left alone:
its display is not a number, and a format written over it would be discarded by the recalculation in
the same step. The expression itself is never touched. A chained cell formats from its dependency's
computed value — `formulaValues` uses the same shared evaluation pass `recalculate` runs — and the
panel passes the note's sibling tables the way the workbook calculation does, so `Table2!B2` resolves
before formatting instead of falling back to a rounded display. Plain cells of the selection are
formatted before the formulas are evaluated, so a formula reads its input's formatted value and the
result does not depend on which cell of the selection comes first.

The recalculation guard then keeps a formatted display when it is a faithful rounding of the computed
value at the precision the display itself carries: `59.28%` reads back as 0.5928, and `33.33%` is 1/3
at two decimal places (half a unit in the last displayed digit is the tolerance, and percent/permille
scale it). That is what lets a repeating decimal keep the percent format instead of collapsing to the
globally rounded `0` on the next pass. Plain displays have no precision of their own and keep the
exactness guard — the global Decimal places setting owns those. A formula cell's display that already
reads as a date is left alone with or without the marker: formatting its serial would destroy the
date, and `dateText` could not restore it. When the computed value changes enough that the old display
is no longer a correct rounding of it, the recalculation writes the global format as before; the note
has no place to store a per-cell format, so a format cannot outlive a value change.

The parser also reads the currency names the writer itself emits — `CZK 2,500.00`, `2 500,00 Kč`,
`US$ 5` — because a formatted result that a formula cannot read back is worse than no format at
all. This is what lets a formula reference a cell that `Format numbers` turned into currency. The
code list is the common currencies, not every ISO code: `TOP`, `CUP` and `ALL` are valid codes but
also ordinary words, and `TOP 5` must stay text.
