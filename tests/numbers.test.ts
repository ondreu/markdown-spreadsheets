import { describe, expect, it } from "vitest";
import {
	clampDecimals,
	formatNumber,
	formatStoredNumber,
	isPlainNumberDisplay,
	isoDateFromSerial,
	isoFromSerial,
	isNumeric,
	numberOptions,
	parseNumber,
	serialFromIsoDate,
	stripInlineMarkdown,
	stripObsidianComments,
} from "../src/model/numbers";

describe("stripInlineMarkdown", () => {
	it("removes balanced wrappers", () => {
		expect(stripInlineMarkdown("**42**")).toBe("42");
		expect(stripInlineMarkdown("*`42`*")).toBe("42");
		expect(stripInlineMarkdown("~~42~~")).toBe("42");
	});

	it("leaves unbalanced markers alone", () => {
		expect(stripInlineMarkdown("**42")).toBe("**42");
		expect(stripInlineMarkdown("1*2")).toBe("1*2");
	});
});

describe("parseNumber", () => {
	it("reads plain numbers", () => {
		expect(parseNumber("42")).toBe(42);
		expect(parseNumber("-3.5")).toBe(-3.5);
		expect(parseNumber("+7")).toBe(7);
		expect(parseNumber(".5")).toBe(0.5);
		expect(parseNumber("1e3")).toBe(1000);
	});

	it("reads the Czech grouped form, non-breaking spaces included", () => {
		expect(parseNumber("1 234,56")).toBeCloseTo(1234.56);
		expect(parseNumber("1 234,56")).toBeCloseTo(1234.56);
		expect(parseNumber("1 234,56")).toBeCloseTo(1234.56);
		expect(parseNumber("1.234.567")).toBe(1234567);
	});

	it("reads the English grouped form", () => {
		expect(parseNumber("1,234.56")).toBeCloseTo(1234.56);
		expect(parseNumber("1,234,567")).toBe(1234567);
	});

	it("treats a lone separator as decimal", () => {
		expect(parseNumber("1,5")).toBe(1.5);
		expect(parseNumber("1.5")).toBe(1.5);
		expect(parseNumber("1,234")).toBe(1.234);
	});

	it("reads the grouped form past versions wrote, through the locale", () => {
		// `2,500` is what 0.14.0 wrote for 2500 in a comma-grouping locale, and what a human types.
		expect(parseNumber("2,500", { locale: "ja-JP" })).toBe(2500);
		expect(parseNumber("2,500", { locale: "en-US" })).toBe(2500);
		expect(parseNumber("2.500", { locale: "de-DE" })).toBe(2500);
		expect(parseNumber("2 500", { locale: "cs-CZ" })).toBe(2500);
	});

	it("reads the Indian grouping the writer used to emit", () => {
		expect(parseNumber("12,34,567", { locale: "en-IN" })).toBe(1234567);
		expect(parseNumber("9,99,999", { locale: "en-IN" })).toBe(999999);
		expect(parseNumber("12,34,567.5", { locale: "en-IN" })).toBeCloseTo(1234567.5);
	});

	it("keeps a leading zero out of the grouping path", () => {
		// `Intl` never writes `0,234`; it is 0.234 typed with the other mark, not 234.
		expect(parseNumber("0,234", { locale: "en-US" })).toBe(0.234);
		expect(parseNumber("0.234", { locale: "de-DE" })).toBe(0.234);
	});

	it("keeps a lone separator that does not group a decimal", () => {
		expect(parseNumber("1,5", { locale: "en-US" })).toBe(1.5);
		expect(parseNumber("1.5", { locale: "de-DE" })).toBe(1.5);
		// cs-CZ groups with a space, so a dot is not its grouping character and stays a decimal.
		expect(parseNumber("1,234", { locale: "cs-CZ" })).toBe(1.234);
		expect(parseNumber("1,234", { locale: "not a locale" })).toBe(1.234);
	});

	it("sees through inline markdown and currency", () => {
		expect(parseNumber("**42**")).toBe(42);
		expect(parseNumber("1 234 Kč")).toBe(1234);
		expect(parseNumber("€ 99,50")).toBeCloseTo(99.5);
	});

	it("reads the currency forms the plugin writes", () => {
		expect(parseNumber("CZK 2,500.00", { locale: "ja-JP" })).toBe(2500);
		expect(parseNumber("2 500,00 Kč", { locale: "cs-CZ" })).toBe(2500);
		expect(parseNumber("2.500,00 CZK", { locale: "de-DE" })).toBe(2500);
		expect(parseNumber("US$ 5")).toBe(5);
		expect(parseNumber("5 Kč")).toBe(5);
		expect(parseNumber("5 kč")).toBe(5);
		// ja-JP writes the fullwidth yen sign, which is a different code point from ¥.
		expect(parseNumber("￥1,234.50", { locale: "ja-JP" })).toBe(1234.5);
	});

	it("does not mistake ordinary words for currency codes", () => {
		// TOP, CUP and ALL are real ISO codes, but also ordinary three-letter words.
		expect(parseNumber("TOP 5")).toBe(null);
		expect(parseNumber("CUP 5")).toBe(null);
		expect(parseNumber("ALL 5")).toBe(null);
	});

	it("reads percentages and accounting negatives", () => {
		expect(parseNumber("50%")).toBe(0.5);
		expect(parseNumber("(1 234,50)")).toBeCloseTo(-1234.5);
	});

	it("rejects anything that is not a number", () => {
		for (const text of ["", "abc", "12abc", "--3", "1.2.3.4a", "N/A", "-", "1 2 3 x"]) {
			expect(parseNumber(text)).toBe(null);
		}
	});

	it("keeps dates out of the numeric path", () => {
		// A dotted date used to lose its dots and export to Excel as 07072026.
		for (const text of ["07.07.2026", "7.7.2026", "1.1.99", "2026-07-07", "07/07/2026", "10.000.5"]) {
			expect(parseNumber(text)).toBe(null);
			// `de-DE` groups with a dot, the character these dates are written with.
			expect(parseNumber(text, { locale: "de-DE" })).toBe(null);
			expect(parseNumber(text, { locale: "en-US" })).toBe(null);
			expect(parseNumber(text, { locale: "cs-CZ" })).toBe(null);
		}
	});

	it("still accepts well-formed grouping", () => {
		expect(parseNumber("1.234.567", { locale: "de-DE" })).toBe(1234567);
		expect(parseNumber("12.345,60", { locale: "de-DE" })).toBeCloseTo(12345.6);
		expect(parseNumber("1,234,567.89", { locale: "en-US" })).toBeCloseTo(1234567.89);
	});

	it("round-trips the grouped text the display writes", () => {
		// Old notes and the status bar still use the grouped form, so it has to read back too.
		for (const locale of ["cs-CZ", "en-US", "de-DE", "ja-JP", "en-IN"]) {
			expect(parseNumber(formatNumber(1234.56, 2, locale), { locale })).toBeCloseTo(1234.56);
		}
		expect(parseNumber(formatNumber(2500, 0, "en-US"), { locale: "en-US" })).toBe(2500);
	});

	it("round-trips the text it stores at every precision", () => {
		const locales = ["cs-CZ", "en-US", "de-DE", "ja-JP", "fr-FR", "pl-PL", "en-IN"] as const;
		for (const locale of locales) {
			const opts = numberOptions({ numberLocale: locale });
			for (const decimals of [0, 1, 2]) {
				for (const value of [-2500, 0, 7, 1234, 1234.56, 2500, 1234567]) {
					const text = formatStoredNumber(value, decimals, locale);
					const expected = Number(value.toFixed(decimals));
					expect(parseNumber(text, opts), `${locale} ${decimals}d ${text}`).toBe(expected);
				}
			}
		}
	});
});

describe("stored-format guards", () => {
	it("recognises a plain number display", () => {
		expect(isPlainNumberDisplay("2500")).toBe(true);
		expect(isPlainNumberDisplay("**1 200**")).toBe(true);
		expect(isPlainNumberDisplay("50%")).toBe(false);
		expect(isPlainNumberDisplay("€ 5")).toBe(false);
		expect(isPlainNumberDisplay("CZK 2,500.00")).toBe(false);
		expect(isPlainNumberDisplay("2 500,00 Kč")).toBe(false);
		expect(isPlainNumberDisplay("(1 234,50)")).toBe(false);
		// A formula display can carry a marker comment; the %% pair is not a percent sign.
		expect(isPlainNumberDisplay("2500 %%cf1%%")).toBe(true);
	});

	it("clamps the shared decimal range", () => {
		expect(clampDecimals(-1)).toBe(0);
		expect(clampDecimals(2.6)).toBe(3);
		expect(clampDecimals(99)).toBe(8);
	});
});

describe("numberOptions", () => {
	it("hands the parser the locale the writer formats with", () => {
		expect(numberOptions({ numberLocale: "ja-JP" })).toEqual({ locale: "ja-JP" });
		// An empty tag is the host locale on both sides, not "no hint".
		expect(numberOptions({ numberLocale: "" })).toEqual({ locale: "" });
	});
});

describe("isNumeric", () => {
	it("agrees with parseNumber", () => {
		expect(isNumeric("1 234,56")).toBe(true);
		expect(isNumeric("kilo")).toBe(false);
	});
});

describe("formatNumber", () => {
	it("respects the decimal count", () => {
		expect(formatNumber(1.5, 0, "en-US")).toBe("2");
		expect(formatNumber(1.5, 3, "en-US")).toBe("1.500");
	});

	it("groups thousands, for display only", () => {
		expect(formatNumber(2500, 0, "en-US")).toBe("2,500");
		expect(formatNumber(2500, 0, "de-DE")).toBe("2.500");
	});

	it("falls back gracefully on a bad locale", () => {
		expect(formatNumber(1.5, 1, "not a locale")).toBe("1.5");
	});
});

describe("formatStoredNumber", () => {
	it("writes no thousands separators, whatever the locale", () => {
		expect(formatStoredNumber(2500, 0, "ja-JP")).toBe("2500");
		expect(formatStoredNumber(1234567, 0, "en-US")).toBe("1234567");
		expect(formatStoredNumber(-2500, 0, "fr-FR")).toBe("-2500");
		expect(formatStoredNumber(1234.56, 2, "cs-CZ")).toBe("1234,56");
		expect(formatStoredNumber(1234.56, 2, "de-DE")).toBe("1234,56");
	});

	it("keeps the decimal mark of the locale", () => {
		expect(formatStoredNumber(1.5, 1, "en-US")).toBe("1.5");
		expect(formatStoredNumber(1.5, 1, "cs-CZ")).toBe("1,5");
	});
});

describe("Obsidian comments", () => {
	it("are stripped when closed, kept when not", () => {
		expect(stripObsidianComments("1 %%a%% 2 %%b%%")).toBe("1  2 ");
		expect(stripObsidianComments("50%%")).toBe("50%%");
		expect(stripObsidianComments("plain")).toBe("plain");
	});

	it("do not stop a formula cell from counting as its value", () => {
		expect(parseNumber("1 250 %%=SUM(B2:B3)%%")).toBe(1250);
		expect(parseNumber("**1 234,5** %%=A1*2%%")).toBeCloseTo(1234.5);
		expect(parseNumber("%%=A1%% 7")).toBe(7);
		expect(parseNumber("%%=A1%%")).toBeNull();
		expect(parseNumber("#DIV/0! %%=1/0%%")).toBeNull();
		expect(isNumeric("12 %%note%%")).toBe(true);
	});
});

describe("dates and serials", () => {
	it("round-trips an ISO date through Excel's serial", () => {
		expect(serialFromIsoDate("2026-03-15")).toBe(46096);
		expect(isoDateFromSerial(46096)).toBe("2026-03-15");
		expect(isoFromSerial(46096)).toBe("2026-03-15");
	});

	it("keeps the time of day, without seconds when there are none", () => {
		expect(isoFromSerial(46096.625)).toBe("2026-03-15 15:00");
		expect(isoFromSerial(46096.500694)).toBe("2026-03-15 12:01");
	});

	it("reads a time-only serial as a time", () => {
		expect(isoFromSerial(0.5)).toBe("1899-12-30 12:00");
	});

	it("refuses what is not a date", () => {
		expect(serialFromIsoDate("2026-02-30")).toBeNull();
		expect(serialFromIsoDate("15. 3. 2026")).toBeNull();
		expect(serialFromIsoDate("2026-03-15 25:00")).toBeNull();
	});

	it("does not turn a date into a number for the rest of the grid", () => {
		// Sorting and the series filler read dates as dates; only a formula wants the serial.
		expect(parseNumber("2026-03-15")).toBeNull();
	});
});
