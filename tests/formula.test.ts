import { describe, expect, it } from "vitest";
import { createModel, getRaw, recomputeUsedRange, setRaw, type GridModel } from "../src/model/GridModel";
import { parseTable } from "../src/model/parse";
import { serializeTable } from "../src/model/serialize";
import {
	FORMULA_FUNCTIONS,
	adjustFormulaRefs,
	buildFormulaCell,
	closeUnbalanced,
	computeColumn,
	editTextOf,
	flattenFormulas,
	hasDateMark,
	isFormulaCell,
	parseFormulaCell,
	setDateMark,
	rawFromEdit,
	recalculate,
	stripFormula,
	toExcelFormula,
	totalsRow,
	translateFormula,
	withLayersOf,
} from "../src/feature/formula";
import { serialFromIsoDate } from "../src/model/numbers";
import { formatStoredResult } from "../src/feature/resultFormat";
import { formatNumbers } from "../src/feature/transform";
import { addInlineFormat, removeInlineFormat } from "../src/feature/ops";

function grid(rows: string[][]): GridModel {
	const model = createModel();
	rows.forEach((row, r) => row.forEach((v, c) => setRaw(model, r, c, v)));
	recomputeUsedRange(model);
	return model;
}

const plain = { format: (v: number) => String(v) };

/** Sets a formula at `label`-style coordinates and recalculates; returns the cell's display. */
function evalAt(model: GridModel, row: number, col: number, expr: string): string {
	setRaw(model, row, col, buildFormulaCell("0", expr));
	recalculate(model, plain);
	return stripFormula(getRaw(model, row, col));
}

describe("formula cell format", () => {
	it("parses the display and the expression", () => {
		expect(parseFormulaCell("1 250 %%=SUM(B2:B3)%%")).toEqual({ display: "1 250", expr: "SUM(B2:B3)" });
		expect(parseFormulaCell("**1 250** %%=SUM(B2:B3)%%")).toEqual({ display: "**1 250**", expr: "SUM(B2:B3)" });
		expect(parseFormulaCell("%%=A1%%")).toEqual({ display: "", expr: "A1" });
		expect(parseFormulaCell("5%%= A1 + 1 %%  ")).toEqual({ display: "5", expr: "A1 + 1" });
	});

	it("rejects what is not exactly one trailing formula comment", () => {
		expect(parseFormulaCell("plain")).toBeNull();
		expect(parseFormulaCell("5 %%note%%")).toBeNull();
		expect(parseFormulaCell("%%=%%")).toBeNull();
		expect(parseFormulaCell("%%=A1%% tail")).toBeNull();
		// Obsidian would pair the first two markers, so the tail is visible text.
		expect(parseFormulaCell("a %% b %%=x%%")).toBeNull();
		// A balanced comment before the formula is fine.
		expect(parseFormulaCell("a %%c%% %%=x%%")).toEqual({ display: "a %%c%%", expr: "x" });
	});

	it("builds, strips and detects", () => {
		expect(buildFormulaCell("3", "A1+A2")).toBe("3 %%=A1+A2%%");
		expect(buildFormulaCell("", "A1")).toBe("%%=A1%%");
		expect(isFormulaCell("3 %%=A1%%")).toBe(true);
		expect(isFormulaCell("3")).toBe(false);
		expect(stripFormula("**3** %%=A1%%")).toBe("**3**");
		expect(stripFormula("text")).toBe("text");
	});

	it("survives a serialize/parse round trip of the table", () => {
		const md = "| A | B |\n| --- | --- |\n| 1 | 3 %%=A2*3%% |\n";
		const once = serializeTable(parseTable(md));
		expect(serializeTable(parseTable(once))).toBe(once);
		expect(getRaw(parseTable(once), 1, 1)).toBe("3 %%=A2*3%%");
	});
});

describe("editing", () => {
	it("shows the formula in the editor", () => {
		expect(editTextOf("3 %%=A1+A2%%")).toBe("=A1+A2");
		expect(editTextOf("**x**")).toBe("**x**");
	});

	it("turns =text into a formula with a placeholder display", () => {
		expect(rawFromEdit("", "=SUM(B2:B3)")).toBe("0 %%=SUM(B2:B3)%%");
		expect(rawFromEdit("", "  = A1 + 1 ")).toBe("0 %%=A1 + 1%%");
	});

	it("keeps the emphasis of the previous value", () => {
		expect(rawFromEdit("**12**", "=A1")).toBe("**0** %%=A1%%");
		expect(rawFromEdit("_**7**_ %%=B1%%", "=A1")).toBe("_**0**_ %%=A1%%");
		expect(rawFromEdit("`7`", "=A1")).toBe("`0` %%=A1%%");
	});

	it("leaves an unchanged formula alone so its value does not flash", () => {
		expect(rawFromEdit("**42** %%=A1*2%%", "=A1*2")).toBe("**42** %%=A1*2%%");
	});

	it("does not treat highlight, escaped or plain text as a formula", () => {
		expect(rawFromEdit("", "==highlight==")).toBe("==highlight==");
		expect(rawFromEdit("", "'=literal")).toBe("=literal");
		expect(rawFromEdit("3 %%=A1%%", "plain")).toBe("plain");
		expect(rawFromEdit("", "=")).toBe("=");
		expect(rawFromEdit("", "=a%%b")).toBe("=a%%b");
	});

	it("wraps in layers, code spans included", () => {
		expect(withLayersOf("~~**x**~~", "5")).toBe("~~**5**~~");
		expect(withLayersOf("plain", "5")).toBe("5");
		expect(withLayersOf("`x`", "a`b")).toBe("``a`b``");
	});
});

describe("expression language", () => {
	const model = (): GridModel =>
		grid([
			["Item", "Qty", "Price", "Note"],
			["a", "2", "1,5", "x"],
			["b", "3", "**2**", ""],
			["c", "", "10 %", "y"],
		]);

	it("does arithmetic with Excel precedence", () => {
		const m = model();
		expect(evalAt(m, 5, 0, "1 + 2 * 3")).toBe("7");
		expect(evalAt(m, 5, 0, "(1 + 2) * 3")).toBe("9");
		expect(evalAt(m, 5, 0, "2 ^ 3 ^ 2")).toBe("64");
		expect(evalAt(m, 5, 0, "-2 ^ 2")).toBe("4");
		expect(evalAt(m, 5, 0, "2 ^ -1")).toBe("0.5");
		expect(evalAt(m, 5, 0, "--3 - +1")).toBe("2");
		expect(evalAt(m, 5, 0, ".5 + 1e1")).toBe("10.5");
		expect(evalAt(m, 5, 0, "0.1 + 0.2")).toBe("0.3");
	});

	it("reads references with the cell's number parsing", () => {
		const m = model();
		expect(evalAt(m, 5, 0, "B2 * C2")).toBe("3");
		expect(evalAt(m, 5, 0, "b3 * c3")).toBe("6");
		expect(evalAt(m, 5, 0, "C4")).toBe("0.1");
		expect(evalAt(m, 5, 0, "$B$2 + B$3")).toBe("5");
		// An empty cell is zero in arithmetic.
		expect(evalAt(m, 5, 0, "B4 + 1")).toBe("1");
	});

	it("reads a cell number in the locale's convention", () => {
		const m = grid([["A"], ["1,234"]]);
		setRaw(m, 2, 0, buildFormulaCell("", "A2*1"));
		recalculate(m, { format: String, numberOpts: { locale: "en-US" } });
		expect(stripFormula(getRaw(m, 2, 0))).toBe("1234");
		// A comma locale reads the same text as a decimal, which is what a Czech user typed.
		recalculate(m, { format: String, numberOpts: { locale: "cs-CZ" } });
		expect(stripFormula(getRaw(m, 2, 0))).toBe("1.234");
	});

	it("reads back the grouping the writer emits in a comma-grouping locale", () => {
		// The repro from issue #22: 1,000 + 2,000 - 500 summed as 1 + 2 - 500.
		const m = grid([["A"], ["1,000"], ["2,000"], ["500"]]);
		setRaw(m, 4, 0, buildFormulaCell("", "A2+A3-A4"));
		recalculate(m, { format: String, numberOpts: { locale: "ja-JP" } });
		expect(stripFormula(getRaw(m, 4, 0))).toBe("2500");
	});

	it("rewrites an existing display when the stored-format opt-in asks for it", () => {
		const m = grid([["A"], ["2500"], ["2500 %%=A2*1%%"], ["%%=A3+1%%"]]);
		const format = (v: number) => formatStoredResult(v, { decimals: 2, locale: "ja-JP", formatted: true });
		// The guard keeps a display that already reads as the value; forceFormat is what lets the
		// opt-in replace it with the configured format.
		recalculate(m, { numberOpts: { locale: "ja-JP" }, format });
		expect(getRaw(m, 2, 0)).toBe("2500 %%=A2*1%%");
		recalculate(m, { numberOpts: { locale: "ja-JP" }, format, forceFormat: true });
		expect(getRaw(m, 2, 0)).toBe("2,500.00 %%=A2*1%%");
		// The dependent formula reads the grouped text back through the locale.
		expect(getRaw(m, 3, 0)).toBe("2,501.00 %%=A3+1%%");
	});

	it("keeps a percent-formatted display through a recalculation at default decimals (#26)", () => {
		// The full #26 round trip: with global Decimal places 0 the stored
		// display is `1`, Format numbers (Percent / 2) writes `59.28%` from the
		// computed value, and the recalculation guard must then leave that text
		// alone — it parses back to the same 0.5928.
		const m = grid([["V"], ["0.5928"], ["1 %%=AVERAGE(A2:A2)%%"]]);
		const n = formatNumbers(
			m,
			{ r1: 2, c1: 0, r2: 2, c2: 0 },
			{ style: "percent", decimals: 2, locale: "en-US", grouping: false },
			{ locale: "en-US" },
		);
		expect(n).toBe(1);
		expect(getRaw(m, 2, 0)).toBe("59.28% %%=AVERAGE(A2:A2)%%");

		const format = (v: number) =>
			formatStoredResult(v, { decimals: 0, locale: "en-US", formatted: false });
		recalculate(m, { numberOpts: { locale: "en-US" }, format });
		expect(getRaw(m, 2, 0)).toBe("59.28% %%=AVERAGE(A2:A2)%%");
	});

	it("keeps percent and currency displays when the opt-in rewrites plain numbers", () => {
		const m = grid([["A"], ["50% %%=1/2%%"], ["$5 %%=10/2%%"], ["2500 %%=A2*0+2500%%"]]);
		const format = (v: number) => formatStoredResult(v, { decimals: 2, locale: "en-US", formatted: true });
		recalculate(m, { numberOpts: { locale: "en-US" }, format, forceFormat: true });
		// A number formatter cannot reproduce these decorations; rewriting the unchanged value would
		// silently change what the cell says.
		expect(getRaw(m, 1, 0)).toBe("50% %%=1/2%%");
		expect(getRaw(m, 2, 0)).toBe("$5 %%=10/2%%");
		expect(getRaw(m, 3, 0)).toBe("2,500.00 %%=A2*0+2500%%");
	});

	it("rewrites a plain display that carries a marker comment", () => {
		const m = grid([["A"], ["2500 %%cf1%% %%=2500%%"]]);
		const format = (v: number) => formatStoredResult(v, { decimals: 2, locale: "en-US", formatted: true });
		recalculate(m, { numberOpts: { locale: "en-US" }, format, forceFormat: true });
		// `%%cf1%%` is not a recognised rule comment, so it stays in the display; the %% pair must
		// not make isPlainNumberDisplay think the cell is percent-decorated.
		expect(getRaw(m, 1, 0)).toBe("2,500.00 %%cf1%% %%=2500%%");
	});

	it("keeps a currency-formatted formula display through a recalculation", () => {
		const m = grid([["A"], ["2500 %%=2500%%"]]);
		const changed = formatNumbers(m, { r1: 1, c1: 0, r2: 1, c2: 0 }, { style: "currency", decimals: 2, locale: "ja-JP", currency: "CZK", grouping: true });
		expect(changed).toBe(1);
		const formatted = getRaw(m, 1, 0);
		expect(stripFormula(formatted)).toMatch(/^CZK\s2,500\.00$/);
		// The display reads back as the number, so the recalculation keeps the currency instead of
		// rewriting it to the plain form.
		recalculate(m, { format: String, numberOpts: { locale: "ja-JP" } });
		expect(getRaw(m, 1, 0)).toBe(formatted);
	});

	it("aggregates skip text and empties", () => {
		const m = model();
		expect(evalAt(m, 5, 0, "SUM(B2:B4)")).toBe("5");
		expect(evalAt(m, 5, 0, "sum(B2:C4)")).toBe("8.6");
		expect(evalAt(m, 5, 0, "AVERAGE(B2:B4)")).toBe("2.5");
		expect(evalAt(m, 5, 0, "AVG(B2:B4)")).toBe("2.5");
		expect(evalAt(m, 5, 0, "MIN(B2:C4)")).toBe("0.1");
		expect(evalAt(m, 5, 0, "MAX(B2:C4; 7)")).toBe("7");
		expect(evalAt(m, 5, 0, "COUNT(A2:D4)")).toBe("5");
		expect(evalAt(m, 5, 0, "COUNTA(A2:D4)")).toBe("10");
		expect(evalAt(m, 5, 0, "MEDIAN(B2:C4)")).toBe("2");
		expect(evalAt(m, 5, 0, "PRODUCT(B2:B4)")).toBe("6");
		expect(evalAt(m, 5, 0, "ROUND(2/3, 2)")).toBe("0.67");
		expect(evalAt(m, 5, 0, "ROUND(1.005, 2)")).toBe("1.01");
		expect(evalAt(m, 5, 0, "ROUND(-1250, -2)")).toBe("-1300");
		expect(evalAt(m, 5, 0, "ABS(-B2)")).toBe("2");
		expect(evalAt(m, 5, 0, "SUM(B2, D2)")).toBe("2");
		expect(evalAt(m, 5, 0, "SUM(B2:B100)")).toBe("5");
	});

	it("reports errors as codes", () => {
		const m = model();
		expect(evalAt(m, 5, 0, "1/0")).toBe("#DIV/0!");
		expect(evalAt(m, 5, 0, "A2 + 1")).toBe("#VALUE!");
		expect(evalAt(m, 5, 0, "SUM(A2 + 1)")).toBe("#VALUE!");
		expect(evalAt(m, 5, 0, "B2:B3 + 1")).toBe("#VALUE!");
		expect(evalAt(m, 5, 0, "1 +")).toBe("#ERROR!");
		expect(evalAt(m, 5, 0, "(1")).toBe("#ERROR!");
		expect(evalAt(m, 5, 0, "1 ? 2")).toBe("#ERROR!");
		expect(evalAt(m, 5, 0, "ROUND(1)")).toBe("#ERROR!");
		expect(evalAt(m, 5, 0, "FOO(1)")).toBe("#NAME?");
		expect(evalAt(m, 5, 0, "Qty * 2")).toBe("#NAME?");
		expect(evalAt(m, 5, 0, "SUM(#REF!)")).toBe("#REF!");
		expect(evalAt(m, 5, 0, "B0")).toBe("#REF!");
		expect(evalAt(m, 5, 0, "AVERAGE(D2:D4)")).toBe("#DIV/0!");
		expect(evalAt(m, 5, 0, "10 ^ 400")).toBe("#NUM!");
	});
});

describe("recalculate", () => {
	it("evaluates in dependency order, through other formulas", () => {
		const m = grid([["A", "B"], ["1", ""], ["2", ""]]);
		// B4 reads B3 which reads B2: written bottom-up on purpose.
		setRaw(m, 3, 1, buildFormulaCell("", "B3 * 10"));
		setRaw(m, 2, 1, buildFormulaCell("", "B2 + A3"));
		setRaw(m, 1, 1, buildFormulaCell("", "A2"));
		const result = recalculate(m, plain);
		expect(getRaw(m, 1, 1)).toBe("1 %%=A2%%");
		expect(getRaw(m, 2, 1)).toBe("3 %%=B2 + A3%%");
		expect(getRaw(m, 3, 1)).toBe("30 %%=B3 * 10%%");
		expect(result.changed).toHaveLength(3);
		expect(result.errors).toEqual([]);
	});

	it("includes formula cells inside a range", () => {
		const m = grid([["A"], ["1"], ["2"], ["%%=A2+A3%%"], ["%%=SUM(A2:A4)%%"]]);
		recalculate(m, plain);
		expect(stripFormula(getRaw(m, 4, 0))).toBe("6");
	});

	it("keeps the emphasis of the display and uses the format callback", () => {
		const m = grid([["A"], ["1234.5"], ["**0** %%=A2*2%%"]]);
		recalculate(m, { format: (v) => v.toFixed(1) });
		expect(getRaw(m, 2, 0)).toBe("**2469.0** %%=A2*2%%");
	});

	it("only writes cells whose text changes", () => {
		const m = grid([["A"], ["1"], ["2 %%=A2*2%%"]]);
		const result = recalculate(m, plain);
		expect(result.changed).toEqual([]);
		setRaw(m, 1, 0, "5");
		expect(recalculate(m, plain).changed).toEqual([{ row: 2, col: 0 }]);
		expect(getRaw(m, 2, 0)).toBe("10 %%=A2*2%%");
	});

	it("detects cycles, self references included, and what depends on them", () => {
		const m = grid([["A", "B", "C"], ["%%=B2%%", "%%=A2%%", "%%=A2+1%%"], ["%%=SUM(A2:A3)%%", "%%=1%%", ""]]);
		const result = recalculate(m, plain);
		expect(stripFormula(getRaw(m, 1, 0))).toBe("#CYCLE!");
		expect(stripFormula(getRaw(m, 1, 1))).toBe("#CYCLE!");
		expect(stripFormula(getRaw(m, 1, 2))).toBe("#CYCLE!");
		expect(stripFormula(getRaw(m, 2, 0))).toBe("#CYCLE!");
		expect(stripFormula(getRaw(m, 2, 1))).toBe("1");
		expect(result.errors.map((e) => e.code)).toEqual(["#CYCLE!", "#CYCLE!", "#CYCLE!", "#CYCLE!"]);
	});

	it("propagates an error from a referenced formula", () => {
		const m = grid([["A"], ["%%=1/0%%"], ["**x** %%=A2+1%%"], ["%%=COUNT(A2:A3)%%"], ["%%=COUNTA(A2:A3)%%"]]);
		const result = recalculate(m, plain);
		expect(getRaw(m, 2, 0)).toBe("**#DIV/0!** %%=A2+1%%");
		// COUNT and COUNTA look past errors, as in Excel.
		expect(stripFormula(getRaw(m, 3, 0))).toBe("0");
		expect(stripFormula(getRaw(m, 4, 0))).toBe("2");
		expect(result.errors[0]).toMatchObject({ row: 1, col: 0, code: "#DIV/0!" });
	});

	it("keeps the map sparse and the shape unchanged", () => {
		const m = grid([["A", "B"], ["1", "%%=A2%%"]]);
		const before = { ...m.usedRange };
		recalculate(m, plain);
		expect(m.usedRange).toEqual(before);
		for (const cell of m.cells.values()) expect(cell.raw.trim()).not.toBe("");
	});

	it("evaluates a long chain without recursion", () => {
		const rows: string[][] = [["A"], ["1"]];
		for (let r = 2; r < 3000; r++) rows.push([`%%=A${r}+1%%`]);
		const m = grid(rows);
		recalculate(m, plain);
		expect(stripFormula(getRaw(m, 2999, 0))).toBe("2999");
	});
});

describe("adjustFormulaRefs", () => {
	function exprAfter(expr: string, change: Parameters<typeof adjustFormulaRefs>[1]): string {
		const m = grid([["H"], [buildFormulaCell("0", expr)]]);
		adjustFormulaRefs(m, change);
		return parseFormulaCell(getRaw(m, 1, 0))?.expr ?? "";
	}

	it("shifts references at or after an inserted row", () => {
		// Model row 2 is label 3.
		expect(exprAfter("A2 + A3 + A4", { kind: "insertRows", at: 2, count: 1 })).toBe("A2 + A4 + A5");
		expect(exprAfter("$A$3*2", { kind: "insertRows", at: 2, count: 2 })).toBe("$A$5*2");
		// An insert at the top moves the header down, and what pointed at it follows.
		expect(exprAfter("A1", { kind: "insertRows", at: 0, count: 1 })).toBe("A2");
	});

	it("grows a range only when the insertion is strictly inside it", () => {
		expect(exprAfter("SUM(B2:B5)", { kind: "insertRows", at: 4, count: 1 })).toBe("SUM(B2:B6)");
		expect(exprAfter("SUM(B2:B5)", { kind: "insertRows", at: 1, count: 1 })).toBe("SUM(B3:B6)");
		expect(exprAfter("SUM(B2:B5)", { kind: "insertRows", at: 5, count: 1 })).toBe("SUM(B2:B5)");
	});

	it("turns references to deleted rows into #REF!", () => {
		expect(exprAfter("A3 + A5", { kind: "deleteRows", at: 2, count: 1 })).toBe("#REF! + A4");
		expect(exprAfter("SUM(A3:A4)*2", { kind: "deleteRows", at: 2, count: 2 })).toBe("SUM(#REF!)*2");
	});

	it("shrinks a range that loses part of itself", () => {
		expect(exprAfter("SUM(B2:B8)", { kind: "deleteRows", at: 3, count: 2 })).toBe("SUM(B2:B6)");
		expect(exprAfter("SUM(B3:B8)", { kind: "deleteRows", at: 1, count: 3 })).toBe("SUM(B2:B5)");
		expect(exprAfter("SUM(B2:B5)", { kind: "deleteRows", at: 3, count: 5 })).toBe("SUM(B2:B3)");
		// Endpoints written backwards keep their order and their `$`.
		expect(exprAfter("SUM(B$8:$B2)", { kind: "deleteRows", at: 3, count: 2 })).toBe("SUM(B$6:$B2)");
	});

	it("handles columns the same way", () => {
		expect(exprAfter("A2 + B2 + C2", { kind: "insertCols", at: 1, count: 1 })).toBe("A2 + C2 + D2");
		expect(exprAfter("SUM(A2:C2)", { kind: "insertCols", at: 1, count: 2 })).toBe("SUM(A2:E2)");
		expect(exprAfter("A2 + B2 + C2", { kind: "deleteCols", at: 1, count: 1 })).toBe("A2 + #REF! + B2");
		expect(exprAfter("SUM(A2:C2)", { kind: "deleteCols", at: 0, count: 1 })).toBe("SUM(A2:B2)");
		expect(exprAfter("SUM(B2:C2)", { kind: "deleteCols", at: 1, count: 2 })).toBe("SUM(#REF!)");
	});

	it("leaves the display and other text untouched, then recalculates to #REF!", () => {
		const m = grid([["A", "B"], ["5", "**5** %%=sum( A2 )%%"]]);
		adjustFormulaRefs(m, { kind: "deleteCols", at: 0, count: 1 });
		expect(getRaw(m, 1, 1)).toBe("**5** %%=sum( #REF! )%%");
		recalculate(m, plain);
		expect(getRaw(m, 1, 1)).toBe("**#REF!** %%=sum( #REF! )%%");
	});
});

describe("emphasising a formula cell", () => {
	it("wraps the display and leaves the comment last", () => {
		const cell = "1 200 %%=SUM(B2:B3)%%";
		expect(addInlineFormat(cell, "bold")).toBe("**1 200** %%=SUM(B2:B3)%%");
		expect(addInlineFormat(cell, "highlight")).toBe("==1 200== %%=SUM(B2:B3)%%");
		// The comment stays parsable, so the value still recalculates after the button was pressed.
		expect(parseFormulaCell(addInlineFormat(cell, "bold"))?.expr).toBe("SUM(B2:B3)");
		expect(removeInlineFormat("**1 200** %%=SUM(B2:B3)%%", "bold")).toBe("1 200 %%=SUM(B2:B3)%%");
	});

	it("reads back the broken shape an older version wrote, and normalises it", () => {
		const broken = "**1 200 %%=SUM(B2:B3)%%**";
		expect(parseFormulaCell(broken)?.display).toBe("**1 200**");
		expect(addInlineFormat(broken, "italic")).toBe("***1 200*** %%=SUM(B2:B3)%%");
	});
});

describe("a formula comment wrapped in emphasis", () => {
	it("is still a formula, with the wrapper put back on the display", () => {
		expect(parseFormulaCell("**1 200 %%=SUM(B2:B3)%%**")).toEqual({ display: "**1 200**", expr: "SUM(B2:B3)" });
		expect(stripFormula("==37 140 %%=SUM(F2:F8)%%==")).toBe("==37 140==");
		expect(editTextOf("~~5 %%=1+4%%~~")).toBe("=1+4");
	});

	it("leaves a cell that is only emphasis alone", () => {
		expect(parseFormulaCell("**Done**")).toBeNull();
		expect(parseFormulaCell("**a %% b**")).toBeNull();
	});

	it("recalculates a wrapped total and normalises the cell on the next write", () => {
		const model = parseTable("| Item | Qty |\n| --- | ---: |\n| a | 2 |\n| b | 3 |\n| **Total** | **5 %%=SUM(B2:B3)%%** |\n");
		setRaw(model, 3, 1, "**9 %%=SUM(B2:B3)%%**");
		const result = recalculate(model, { ...plain });
		expect(result.changed.length).toBeGreaterThan(0);
		expect(getRaw(model, 3, 1)).toBe("**5** %%=SUM(B2:B3)%%");
	});
});

describe("toExcelFormula", () => {
	it("normalises to Excel syntax", () => {
		expect(toExcelFormula("avg(b2:b3; 1)")).toBe("AVERAGE(B2:B3,1)");
		expect(toExcelFormula("ROUND( $a$1 / 3 , 2 )")).toBe("ROUND($A$1/3,2)");
		expect(toExcelFormula("SUM(#REF!)")).toBe("SUM(#REF!)");
	});

	it("refuses what does not parse", () => {
		expect(toExcelFormula("1 +")).toBeNull();
		expect(toExcelFormula("[Qty] * 2")).toBeNull();
	});
});

describe("totalsRow", () => {
	it("labels the first text column and sums the numeric ones", () => {
		const m = grid([
			["Item", "Qty", "Price", "Note"],
			["a", "2", "1,5", "x"],
			["b", "3", "2", "7"],
			["c", "", "n/a", ""],
		]);
		const row = totalsRow(m, { fn: "SUM", label: "**Total**" });
		expect(row).toBe(4);
		expect(getRaw(m, 4, 0)).toBe("**Total**");
		expect(getRaw(m, 4, 1)).toBe("0 %%=SUM(B2:B4)%%");
		expect(getRaw(m, 4, 2)).toBe("0 %%=SUM(C2:C4)%%");
		// Half numeric is not a majority.
		expect(getRaw(m, 4, 3)).toBe("");
		recalculate(m, plain);
		expect(stripFormula(getRaw(m, 4, 1))).toBe("5");
		expect(stripFormula(getRaw(m, 4, 2))).toBe("3.5");
		expect(m.usedRange.rows).toBe(5);
	});

	it("puts a formula in column A too when everything is numeric", () => {
		const m = grid([["X", "Y"], ["1", "2"], ["3", "4"]]);
		const row = totalsRow(m, { fn: "AVERAGE", label: "Avg" });
		expect(getRaw(m, row, 0)).toBe("0 %%=AVERAGE(A2:A3)%%");
		expect(getRaw(m, row, 1)).toBe("0 %%=AVERAGE(B2:B3)%%");
	});
});

describe("computeColumn", () => {
	it("writes literal values row by row from letters or header names", () => {
		const m = grid([
			["Item", "**Qty**", "Price", "Total"],
			["a", "2", "1,5", ""],
			["b", "3", "x", "**old**"],
			["", "", "", ""],
			["c", "4", "2", ""],
		]);
		const result = computeColumn(m, 3, "[qty] * [ Price ]", plain);
		expect(getRaw(m, 1, 3)).toBe("3");
		expect(getRaw(m, 2, 3)).toBe("**#VALUE!**");
		expect(getRaw(m, 3, 3)).toBe("");
		expect(getRaw(m, 4, 3)).toBe("8");
		expect(result).toEqual({ written: 3, errors: 1 });
		expect(isFormulaCell(getRaw(m, 1, 3))).toBe(false);

		computeColumn(m, 3, "=B * 10 + ROUND(C / 3, 1)", plain);
		expect(getRaw(m, 1, 3)).toBe("20.5");
	});

	it("can create a new column and reads formula displays", () => {
		const m = grid([["A", "B"], ["1", "4 %%=A2*4%%"]]);
		computeColumn(m, 2, "A + B", plain);
		expect(getRaw(m, 1, 2)).toBe("5");
		expect(m.usedRange.cols).toBe(3);
	});

	it("writes nothing for an expression that cannot work", () => {
		const m = grid([["A", "B"], ["1", "keep"]]);
		const bad = computeColumn(m, 1, "[Nope] * 2", plain);
		expect(bad.written).toBe(0);
		expect(bad.problem).toBeTruthy();
		expect(computeColumn(m, 1, "A *", plain).written).toBe(0);
		// A bare word past the last column is not a column letter.
		expect(computeColumn(m, 1, "Qty * 2", plain).written).toBe(0);
		expect(getRaw(m, 1, 1)).toBe("keep");
	});
});

describe("recalculate keeps a display that already has the right value", () => {
	it("does not rewrite a number formatted for another locale", () => {
		const m = parseTable("| A |\n| --- |\n| 1200 |\n| 1 200 %%=SUM(A2:A2)%% |\n");
		const result = recalculate(m, { format: (n) => n.toLocaleString("en-US") });
		expect(result.changed).toHaveLength(0);
		expect(getRaw(m, 2, 0)).toBe("1 200 %%=SUM(A2:A2)%%");
	});
});

describe("conditions", () => {
	const table = (): GridModel =>
		grid([
			["Item", "Kind", "Qty", "Price"],
			["Movers", "Moving", "2", "1200"],
			["Desks", "Furniture", "3", "6980"],
			["Chairs", "Furniture", "5", "640"],
			["Lamps", "Light", "4", "890"],
		]);
	const at = (expr: string, row = 6, col = 0): string => evalAt(table(), row, col, expr);

	it("takes the branch it should, and only that one", () => {
		expect(at('IF(C2>2,"many","few")')).toBe("few");
		expect(at('IF(C3>=3,"many","few")')).toBe("many");
		expect(at("IF(TRUE,5,1/0)")).toBe("5");
		expect(at("IF(FALSE,1/0,5)")).toBe("5");
		// Excel shows FALSE for a missing third argument; an empty cell reads better in a note.
		expect(at("IF(FALSE,5)")).toBe("");
	});

	it("compares text without case and numbers by value", () => {
		expect(at('IF(B2="moving","same","other")')).toBe("same");
		expect(at('IF(B2<>"Moving","other","same")')).toBe("same");
		expect(at("IF(C2=2,10,20)")).toBe("10");
		expect(at('IF(D3>1000,"dear","cheap")')).toBe("dear");
		// Text sorts after numbers, as in Excel.
		expect(at('IF("abc">5,"text wins","number wins")')).toBe("text wins");
	});

	it("joins text with &", () => {
		expect(at('A2 & " (" & C2 & " pcs)"')).toBe("Movers (2 pcs)");
		expect(at('IF(C2>1,"qty " & C2,"none")')).toBe("qty 2");
	});

	it("catches an error with IFERROR", () => {
		expect(at('IFERROR(1/0,"n/a")')).toBe("n/a");
		expect(at("IFERROR(C2*2,0)")).toBe("4");
		expect(at('IFERROR(SUM(D2:D5),"n/a")')).toBe("9710");
	});

	it("combines conditions with AND, OR and NOT", () => {
		expect(at('IF(AND(C2>1,D2>1000),"both","no")')).toBe("both");
		expect(at('IF(OR(C2>9,D2>1000),"either","no")')).toBe("either");
		expect(at('IF(NOT(B2="Furniture"),"not furniture","furniture")')).toBe("not furniture");
		expect(at("AND(TRUE,TRUE)")).toBe("TRUE");
		expect(at("OR(FALSE,FALSE)")).toBe("FALSE");
	});

	it("writes a text result as a plain cell that still reads without the plugin", () => {
		const m = table();
		setRaw(m, 6, 0, buildFormulaCell("0", 'IF(C2>2,"many","few")'));
		recalculate(m, plain);
		expect(getRaw(m, 6, 0)).toBe('few %%=IF(C2>2,"many","few")%%');
		expect(stripFormula(getRaw(m, 6, 0))).toBe("few");
		// A line break inside a result would break the row.
		expect(at('"a\nb"')).toBe("a b");
	});
});

describe("conditional aggregates", () => {
	const table = (): GridModel =>
		grid([
			["Item", "Kind", "Qty", "Price"],
			["Movers", "Moving", "2", "1200"],
			["Desks", "Furniture", "3", "6980"],
			["Chairs", "Furniture", "5", "640"],
			["Lamps", "Light", "4", "890"],
		]);
	const at = (expr: string, row = 6, col = 0): string => evalAt(table(), row, col, expr);

	it("sums by a text criterion", () => {
		expect(at('SUMIF(B2:B5,"Furniture",C2:C5)')).toBe("8");
		expect(at('SUMIF(B2:B5,"furniture",C2:C5)')).toBe("8");
		expect(at('SUMIF(B2:B5,"Nope",C2:C5)')).toBe("0");
	});

	it("sums by a comparison in the criterion", () => {
		expect(at('SUMIF(C2:C5,">2")')).toBe("12");
		expect(at('SUMIF(C2:C5,"<=2",D2:D5)')).toBe("1200");
		expect(at('SUMIF(D2:D5,"<>640")')).toBe("9070");
	});

	it("counts, including wildcards and empty cells", () => {
		expect(at('COUNTIF(B2:B5,"Furniture")')).toBe("2");
		expect(at('COUNTIF(A2:A5,"*esk*")')).toBe("1");
		expect(at('COUNTIF(A2:A5,"*airs")')).toBe("1");
		expect(at('COUNTIF(B2:B5,"")')).toBe("0");
		expect(at('COUNTIF(B2:B5,"<>")')).toBe("4");
	});

	it("averages the matches", () => {
		expect(at('AVERAGEIF(B2:B5,"Furniture",C2:C5)')).toBe("4");
		expect(at('AVERAGEIF(B2:B5,"Nope",C2:C5)')).toBe("#DIV/0!");
	});

	it("handles several criteria", () => {
		expect(at('SUMIFS(C2:C5,B2:B5,"Furniture",C2:C5,">3")')).toBe("5");
		expect(at('COUNTIFS(B2:B5,"Furniture",D2:D5,"<1000")')).toBe("1");
		expect(at('AVERAGEIFS(D2:D5,B2:B5,"Furniture")')).toBe("3810");
		// Too few arguments for one value range plus one pair.
		expect(at('SUMIFS(C2:C5,B2:B5)')).toBe("#ERROR!");
	});
});

describe("new functions in the other paths", () => {
	it("exports to Excel syntax with its own separators", () => {
		expect(toExcelFormula('IF(A2>3,"yes","no")')).toBe('IF(A2>3,"yes","no")');
		expect(toExcelFormula("AVG(A2:A5)")).toBe("AVERAGE(A2:A5)");
		expect(toExcelFormula("SUM(A2:A3;B2:B3)")).toBe("SUM(A2:A3,B2:B3)");
	});

	it("leaves a reference inside a string alone when rows move", () => {
		const m = grid([["A", "B"], ["1", ""]]);
		setRaw(m, 1, 1, buildFormulaCell("", '"B2" & B2'));
		adjustFormulaRefs(m, { kind: "insertRows", at: 1, count: 2 });
		// The expression moves; the cell itself is moved by the row operation, not here.
		expect(parseFormulaCell(getRaw(m, 1, 1))?.expr).toBe('"B2" & B4');
	});

	it("computes a column that returns text", () => {
		const m = grid([
			["Item", "Qty"],
			["Movers", "2"],
			["Desks", "3"],
		]);
		const result = computeColumn(m, 2, 'A & " x" & B', plain);
		expect(result.written).toBe(2);
		expect(getRaw(m, 1, 2)).toBe("Movers x2");
	});

	it("reports the reason an error happened", () => {
		const m = grid([["A", "B"], ["text", ""], ["", ""]]);
		setRaw(m, 1, 1, buildFormulaCell("0", 'IF(A2="x",1,2)'));
		setRaw(m, 2, 1, buildFormulaCell("0", "A2+1"));
		const result = recalculate(m, plain);
		expect(result.errors).toHaveLength(1);
		expect(result.errors[0]).toMatchObject({ row: 2, col: 1, code: "#VALUE!" });
		expect(result.errors[0].message).toContain("number");
	});
});

describe("translateFormula", () => {
	it("moves relative references and leaves anchored ones", () => {
		expect(translateFormula("A2+B2", 1, 0)).toBe("A3+B3");
		expect(translateFormula("$A$2+B2", 1, 1)).toBe("$A$2+C3");
		expect(translateFormula("$A2+A$2", 1, 1)).toBe("$A3+B$2");
		expect(translateFormula("SUM(B2:C2)", 2, 0)).toBe("SUM(B4:C4)");
	});

	it("keeps text, functions and separators exactly as written", () => {
		expect(translateFormula('IF(B2>1,"B2 is big",AVG(B2:C2))', 1, 0)).toBe('IF(B3>1,"B2 is big",AVG(B3:C3))');
	});

	it("turns a reference that would leave the sheet into #REF!", () => {
		expect(translateFormula("A2+B10", -5, 0)).toBe("#REF!+B5");
	});

	it("moves what it can and comes back null only when the text is not tokenizable", () => {
		// A half-typed formula has no meaning yet; its references still move.
		expect(translateFormula("A2+", 1, 0)).toBe("A3+");
		expect(translateFormula('A2+"x', 1, 0)).toBeNull();
	});
});

describe("function suggestions", () => {
	it("offers only names the parser knows", () => {
		const m = grid([["A"], ["1"]]);
		for (const doc of FORMULA_FUNCTIONS) {
			// Arity may be wrong for a bare call; an unknown name is the failure this guards.
			expect(evalAt(m, 3, 0, `${doc.name}()`), doc.name).not.toBe("#NAME?");
		}
	});

	it("has a signature and a description for every entry", () => {
		for (const doc of FORMULA_FUNCTIONS) {
			expect(doc.summary.trim(), doc.name).not.toBe("");
			// A constant takes no arguments; everything else has at least one.
			expect(doc.signature === "" || /^[a-zA-Z]/.test(doc.signature), doc.name).toBe(true);
		}
	});

	it("leads with the functions a table actually uses", () => {
		expect(FORMULA_FUNCTIONS.slice(0, 3).map((f) => f.name)).toEqual(["SUM", "IF", "AVERAGE"]);
	});
});

describe("closeUnbalanced", () => {
	it("closes what pointing a range into a function leaves open", () => {
		expect(closeUnbalanced("=SUM(B2:B5")).toBe("=SUM(B2:B5)");
		expect(closeUnbalanced("=SUM(")).toBe("=SUM()");
		expect(closeUnbalanced("=IF(A2>1,SUM(B2:B5")).toBe("=IF(A2>1,SUM(B2:B5))");
	});

	it("leaves a balanced formula, and a formula with too many closers, alone", () => {
		expect(closeUnbalanced("=SUM(B2:B5)")).toBe("=SUM(B2:B5)");
		expect(closeUnbalanced("=A2+B2")).toBe("=A2+B2");
		expect(closeUnbalanced("=SUM(B2:B5))")).toBe("=SUM(B2:B5))");
	});

	it("does not count brackets inside a string", () => {
		expect(closeUnbalanced('=IF(A2="(","x","y")')).toBe('=IF(A2="(","x","y")');
		expect(closeUnbalanced('=A2&"("')).toBe('=A2&"("');
	});

	it("does not touch text that is not a formula", () => {
		expect(closeUnbalanced("Total (draft")).toBe("Total (draft");
		expect(closeUnbalanced("==highlight (")).toBe("==highlight (");
	});

	it("keeps trailing spaces outside the bracket it adds", () => {
		expect(closeUnbalanced("=SUM(B2:B5 ")).toBe("=SUM(B2:B5 )");
	});
});

describe("adjustFormulaRefs above the header", () => {
	it("moves a reference with the cell when a row goes in at the top", () => {
		const m = grid([["H", "Total"], ["5", "%%=A1*2%%"]]);
		adjustFormulaRefs(m, { kind: "insertRows", at: 0, count: 1 });
		expect(parseFormulaCell(getRaw(m, 1, 1))?.expr).toBe("A2*2");
	});

	it("still refuses to delete the header row", () => {
		const m = grid([["H", "Total"], ["5", "%%=A1*2%%"]]);
		adjustFormulaRefs(m, { kind: "deleteRows", at: 0, count: 1 });
		// Deleting row 1 is not a thing, so nothing moves and the reference stays where it was.
		expect(parseFormulaCell(getRaw(m, 1, 1))?.expr).toBe("A1*2");
	});
});

describe("lookups", () => {
	const table = (): GridModel =>
		grid([
			["Code", "Name", "Qty"],
			["A-1", "Bolt", "4"],
			["B-2", "Nut", "7"],
			["C-3", "Washer", "2"],
		]);

	it("XLOOKUP returns the value beside the matching key", () => {
		const m = table();
		expect(evalAt(m, 1, 3, 'XLOOKUP("B-2", A2:A4, B2:B4)')).toBe("Nut");
		expect(evalAt(m, 2, 3, 'XLOOKUP("B-2", A2:A4, C2:C4)')).toBe("7");
	});

	it("XLOOKUP takes a fallback, and says #N/A without one", () => {
		const m = table();
		expect(evalAt(m, 1, 3, 'XLOOKUP("ZZ", A2:A4, B2:B4, "none")')).toBe("none");
		expect(evalAt(m, 2, 3, 'XLOOKUP("ZZ", A2:A4, B2:B4)')).toBe("#N/A");
	});

	it("matches without case, as Excel does", () => {
		expect(evalAt(table(), 1, 3, 'XLOOKUP("b-2", A2:A4, B2:B4)')).toBe("Nut");
	});

	it("MATCH gives the position and INDEX reads one", () => {
		const m = table();
		expect(evalAt(m, 1, 3, 'MATCH("Nut", B2:B4, 0)')).toBe("2");
		expect(evalAt(m, 2, 3, "INDEX(B2:B4, 2)")).toBe("Nut");
		expect(evalAt(m, 3, 3, "INDEX(B2:C4, 2, 2)")).toBe("7");
	});

	it("refuses a position outside the range, and an approximate match", () => {
		const m = table();
		expect(evalAt(m, 1, 3, "INDEX(B2:B4, 9)")).toBe("#REF!");
		expect(evalAt(m, 2, 3, 'MATCH("x", B2:B4, 1)')).toBe("#VALUE!");
		expect(evalAt(m, 3, 3, 'MATCH("x", B2:B4, 0)')).toBe("#N/A");
	});

	it("writes XLOOKUP with the prefix Excel stores it under", () => {
		expect(toExcelFormula('XLOOKUP("A", B2:B4, C2:C4)')).toBe('_xlfn.XLOOKUP("A",B2:B4,C2:C4)');
	});
});

describe("a date in a cell", () => {
	it("is a serial number to a formula, so dates subtract to days", () => {
		const m = grid([
			["Start", "End", "Days"],
			["2026-03-01", "2026-03-15", ""],
		]);
		expect(evalAt(m, 1, 2, "B2-A2")).toBe("14");
	});

	it("compares as a number", () => {
		const m = grid([
			["When", "After"],
			["2026-01-01", ""],
			["2026-06-01", ""],
		]);
		expect(evalAt(m, 1, 1, 'IF(A3>A2, "later", "earlier")')).toBe("later");
	});

	it("still reads as the date it was typed as", () => {
		const m = grid([["When"], ["2026-03-15"]]);
		recalculate(m, plain);
		expect(stripFormula(getRaw(m, 1, 0))).toBe("2026-03-15");
	});

	it("agrees with the serial the reader would write", () => {
		expect(serialFromIsoDate("2026-03-15")).toBe(46096);
	});
});

describe("a date a formula computes", () => {
	it("is written as a date when the cell is marked", () => {
		const m = grid([["When", "Plus"], ["2026-03-01", "0 %%=A2+30%%"]]);
		setRaw(m, 1, 1, setDateMark(getRaw(m, 1, 1), true));
		expect(getRaw(m, 1, 1)).toBe("0 %%date%% %%=A2+30%%");
		recalculate(m, plain);
		expect(stripFormula(getRaw(m, 1, 1))).toBe("2026-03-31");
	});

	it("stays a number when it is not", () => {
		const m = grid([["When", "Plus"], ["2026-03-01", "0 %%=A2+30%%"]]);
		recalculate(m, plain);
		expect(stripFormula(getRaw(m, 1, 1))).toBe(String(serialFromIsoDate("2026-03-01")! + 30));
	});

	it("keeps a cell that already shows a date showing one", () => {
		const m = grid([["When", "Plus"], ["2026-03-01", "2026-03-01 %%=A2+30%%"]]);
		recalculate(m, plain);
		expect(stripFormula(getRaw(m, 1, 1))).toBe("2026-03-31");
	});

	it("does not turn a difference of days into a date", () => {
		// The classic trap: the cell used to show a date, the formula now returns 14.
		const m = grid([
			["From", "To", "Days"],
			["2026-03-01", "2026-03-15", "2026-03-01 %%=B2-A2%%"],
		]);
		recalculate(m, plain);
		expect(stripFormula(getRaw(m, 1, 2))).toBe("14");
	});

	it("shows TODAY() as a date, and a difference from it as a number", () => {
		const m = grid([
			["A", "B"],
			["2026-03-01", ""],
		]);
		setRaw(m, 0, 1, buildFormulaCell("", "TODAY()"));
		setRaw(m, 1, 1, buildFormulaCell("", "TODAY()-A2"));
		recalculate(m, plain);
		expect(stripFormula(getRaw(m, 0, 1))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(stripFormula(getRaw(m, 1, 1))).toMatch(/^\d+$/);
	});

	it("shows NOW() with the time of day", () => {
		const m = grid([["Now"], [""]]);
		setRaw(m, 1, 0, buildFormulaCell("", "NOW()"));
		recalculate(m, plain);
		expect(stripFormula(getRaw(m, 1, 0))).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/);
	});

	it("survives being marked and unmarked", () => {
		const start = "2026-03-15 %%=A2+30%%";
		const marked = setDateMark(start, true);
		// One `%%` pair, or the comment ends early and the formula stops being a formula.
		expect(marked).toBe("2026-03-15 %%date%% %%=A2+30%%");
		expect(parseFormulaCell(marked)?.display).toBe("2026-03-15");
		expect(parseFormulaCell(marked)?.expr).toBe("A2+30");
		expect(setDateMark(marked, false)).toBe(start);
	});

	it("keeps a rule and the marker through a recalculation", () => {
		const m = grid([
			["A", "B"],
			["1", "0 %%cf B2>5 bold%% %%=A2*10%%"],
		]);
		recalculate(m, plain);
		expect(getRaw(m, 1, 1)).toBe("10 %%cf B2>5 bold%% %%=A2*10%%");
	});

	it("leaves a conditional rule where it was", () => {
		const marked = setDateMark("0 %%cf B2>10 bold%% %%=A2+30%%", true);
		expect(marked).toBe("0 %%cf B2>10 bold%% %%date%% %%=A2+30%%");
		expect(parseFormulaCell(marked)?.display).toBe("0");
		expect(setDateMark(marked, false)).toBe("0 %%cf B2>10 bold%% %%=A2+30%%");
	});

	it("marks a cell with no formula without breaking it", () => {
		expect(setDateMark("2026-03-15", true)).toBe("2026-03-15 %%date%%");
		expect(hasDateMark("2026-03-15 %%date%%")).toBe(true);
		expect(setDateMark("2026-03-15 %%date%%", false)).toBe("2026-03-15");
	});
});

describe("flattenFormulas", () => {
	it("replaces every formula with the value it shows", () => {
		const m = grid([
			["A", "B"],
			["1", "10 %%=A2*10%%"],
			["2", "20 %%=A2*20%%"],
		]);
		recalculate(m, plain);
		expect(flattenFormulas(m)).toBe(2);
		expect(getRaw(m, 1, 1)).toBe("10");
		expect(getRaw(m, 2, 1)).toBe("20");
	});

	it("leaves a rule in the cell it was written in", () => {
		const m = grid([["A"], ["5 %%cf A2>3 bold%% %%=2+3%%"]]);
		expect(flattenFormulas(m)).toBe(1);
		expect(getRaw(m, 1, 0)).toBe("5 %%cf A2>3 bold%%");
	});

	it("does nothing to a table without formulas", () => {
		const m = grid([["A"], ["1"]]);
		expect(flattenFormulas(m)).toBe(0);
	});
});
