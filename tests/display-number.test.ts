import { describe, expect, it } from "vitest";
import { groupForDisplay } from "../src/feature/displayNumber";
import { groupThousandsText } from "../src/model/numbers";

describe("groupThousandsText", () => {
	it("groups the integer part and keeps the fraction as typed", () => {
		expect(groupThousandsText("2500", "ja-JP")).toBe("2,500");
		expect(groupThousandsText("1234.56", "en-US")).toBe("1,234.56");
		expect(groupThousandsText("1234,56", "cs-CZ")).toBe("1\u00a0234,56");
		expect(groupThousandsText("-2500", "en-US")).toBe("-2,500");
		expect(groupThousandsText("0,5", "cs-CZ")).toBe("0,5");
		// Four integer digits cannot be a thousands group, so three decimals are safe to read.
		expect(groupThousandsText("1234.567", "en-US")).toBe("1,234.567");
	});

	it("refuses what it cannot format without guessing", () => {
		for (const text of ["1,234", "1.234", "50 %", "€ 99", "2026-03-15", "abc", "", "007", "1e3", "(2500)"]) {
			expect(groupThousandsText(text, "en-US")).toBe(null);
		}
		// The mark is not this locale's, and re-reading it would guess which convention it is.
		expect(groupThousandsText("1234.567", "cs-CZ")).toBe(null);
	});
});

describe("groupForDisplay", () => {
	it("groups the visible number and keeps emphasis and comments", () => {
		expect(groupForDisplay("2500", "ja-JP")).toBe("2,500");
		expect(groupForDisplay("**2500**", "ja-JP")).toBe("**2,500**");
		expect(groupForDisplay("2500 %%=A1+A2%%", "ja-JP")).toBe("2,500 %%=A1+A2%%");
		expect(groupForDisplay("**2500** %%=A1%%", "ja-JP")).toBe("**2,500** %%=A1%%");
		expect(groupForDisplay("2500 %%cf A1:A5 > 100 bold%% %%=A1%%", "ja-JP")).toBe(
			"2,500 %%cf A1:A5 > 100 bold%% %%=A1%%",
		);
	});

	it("leaves everything that is not a plain number alone", () => {
		for (const raw of ["50 %", "€ 99", "2026-03-15", "hello", "`2500`", "1,234", "", "Total 2500"]) {
			expect(groupForDisplay(raw, "ja-JP")).toBe(raw);
		}
	});
});
