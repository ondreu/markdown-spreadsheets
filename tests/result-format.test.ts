import { describe, expect, it } from "vitest";
import { formatStoredResult } from "../src/feature/resultFormat";
import { numberOptions, parseNumber } from "../src/model/numbers";

describe("formatStoredResult", () => {
	it("keeps the plain stored form by default", () => {
		expect(formatStoredResult(2500, { decimals: 2, locale: "en-US", formatted: false })).toBe("2500");
		expect(formatStoredResult(1234.56, { decimals: 2, locale: "cs-CZ", formatted: false })).toBe("1234,56");
		expect(formatStoredResult(1.5, { decimals: 2, locale: "en-US", formatted: false })).toBe("1.50");
	});

	it("writes the whole configured format when opted in", () => {
		expect(formatStoredResult(2500, { decimals: 2, locale: "en-US", formatted: true })).toBe("2,500.00");
		expect(formatStoredResult(2500, { decimals: 2, locale: "ja-JP", formatted: true })).toBe("2,500.00");
		expect(formatStoredResult(2500, { decimals: 0, locale: "en-US", formatted: true })).toBe("2,500");
		expect(formatStoredResult(-2500, { decimals: 2, locale: "de-DE", formatted: true })).toBe("-2.500,00");
	});

	it("clamps a hand-edited decimal count to the shared range", () => {
		expect(formatStoredResult(2500, { decimals: 99, locale: "en-US", formatted: true })).toBe("2,500.00000000");
		expect(formatStoredResult(2500, { decimals: -1, locale: "en-US", formatted: false })).toBe("2500");
	});

	it("ignores the opt-in without an explicit locale", () => {
		// The note must not depend on the machine that happened to write it (decision 48).
		expect(formatStoredResult(2500, { decimals: 2, locale: "", formatted: true })).toBe("2500");
		expect(formatStoredResult(1234.56, { decimals: 2, locale: "", formatted: true })).toBe("1234.56");
	});

	it("round-trips the formatted text through the locale", () => {
		const locales = ["cs-CZ", "en-US", "de-DE", "ja-JP", "fr-FR", "pl-PL", "en-IN"] as const;
		for (const locale of locales) {
			const opts = numberOptions({ numberLocale: locale });
			for (const decimals of [0, 1, 2]) {
				for (const value of [-2500, 0, 7, 1234, 1234.56, 2500, 1234567]) {
					const text = formatStoredResult(value, { decimals, locale, formatted: true });
					const expected = Number(value.toFixed(decimals));
					expect(parseNumber(text, opts), `${locale} ${decimals}d ${text}`).toBe(expected);
				}
			}
		}
	});
});
