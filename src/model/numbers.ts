/**
 * Locale-tolerant number parsing and formatting for the aggregations of §12.
 *
 * Cell content is markdown text, so this has to survive `**42**`, `1 234,56` with a
 * non-breaking space, currency symbols and a trailing percent sign.
 */

/** Every space-like character that can turn up as a thousands separator. */
const SPACES = /[\s\u00a0\u202f\u2009\u2007\u2060]/g;
/** Currency symbols and the Unicode currency block. */
const CURRENCY = /[$€£¥₽₴₹¢₠-₿]/g;
/** The same set without the stateful `g` flag, for a single test. */
const CURRENCY_MARK = /[$€£¥₽₴₹¢₠-₿]/;
const PERCENT_MARK = /[%\u2030]/;

/**
 * The currency names and codes the plugin itself can write.
 *
 * `Intl` writes a symbol for USD/EUR/JPY but a code for CZK (`CZK 2,500.00`) and a word for Czech
 * (`2 500,00 Kč`). The parser has to read back what the writer produced, or a formula that
 * references a formatted cell stops seeing a number.
 *
 * The code list is deliberately the common currencies, not every ISO code: `TOP`, `CUP` and `ALL`
 * are valid codes for Tonga, Cuba and Albania, and treating them as currency would turn a text
 * cell such as `TOP 5` into a number. The words are the common non-ISO forms.
 */
const KNOWN_CURRENCIES = new Set([
	"AED", "AUD", "BGN", "BRL", "CAD", "CHF", "CNY", "CZK", "DKK", "EGP", "EUR", "GBP", "HKD", "HUF",
	"IDR", "ILS", "INR", "ISK", "JPY", "KRW", "MXN", "MYR", "NOK", "NZD", "PHP", "PLN", "RON", "RSD",
	"RUB", "SAR", "SEK", "SGD", "THB", "TRY", "UAH", "USD", "ZAR",
]);
const CURRENCY_WORDS = new Set(["kč", "zł", "kr", "kr.", "us$", "r$", "c$", "a$", "jp¥", "cn¥"]);

function isCurrencyWord(token: string): boolean {
	const bare = token.replace(/\.$/, "");
	return (
		CURRENCY_WORDS.has(token.toLowerCase()) ||
		CURRENCY_WORDS.has(bare.toLowerCase()) ||
		KNOWN_CURRENCIES.has(token.toUpperCase()) ||
		KNOWN_CURRENCIES.has(bare.toUpperCase())
	);
}

/** Drops a leading or trailing currency code/word, leaving the number it decorates. */
function stripCurrencyName(text: string): string {
	const lead = /^(\p{L}{2,3}\.?)\s+/u.exec(text);
	if (lead && isCurrencyWord(lead[1])) return text.slice(lead[0].length);
	const trail = /\s+((?:\p{L}{1,3}\.?)|(?:\p{L}{1,2}\$))$/u.exec(text);
	if (trail && isCurrencyWord(trail[1])) return text.slice(0, trail.index);
	// `US$ 5`, `JP¥ 5`: letters glued to the symbol, which is stripped later.
	return text.replace(/^[A-Za-z]{1,2}(?=[$€£¥₽₴₹¢₠-₿])/, "");
}
const NUMERIC_CORE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

const INLINE_WRAPPERS = ["**", "__", "~~", "*", "_", "`"];

/** Strips balanced inline markdown wrappers so `**42**` still counts as a number. */
export function stripInlineMarkdown(s: string): string {
	let out = s.trim();
	let changed = true;
	while (changed) {
		changed = false;
		for (const w of INLINE_WRAPPERS) {
			if (out.length > w.length * 2 && out.startsWith(w) && out.endsWith(w)) {
				out = out.slice(w.length, out.length - w.length).trim();
				changed = true;
				break;
			}
		}
	}
	return out;
}

/**
 * Removes every closed `%%…%%` Obsidian comment.
 *
 * A formula cell is `1 250 %%=SUM(B2:B3)%%` (see `src/feature/formula.ts`), and Obsidian hides the
 * comment, so the cell reads as 1 250 and has to count as that in sums and sorts. An unclosed `%%`
 * is left alone: it is not a comment we can bound, and the cell stays non-numeric.
 */
export function stripObsidianComments(s: string): string {
	if (!s.includes("%%")) return s;
	let out = "";
	let at = 0;
	for (;;) {
		const open = s.indexOf("%%", at);
		const close = open === -1 ? -1 : s.indexOf("%%", open + 2);
		if (close === -1) return out + s.slice(at);
		out += s.slice(at, open);
		at = close + 2;
	}
}

/**
 * True when a cell display is a plain number, with no percent, currency or accounting decoration.
 *
 * `forceFormat` may only rewrite these: `50%` and `€ 5` are formats a number formatter cannot
 * reproduce, and rewriting an unchanged value would silently change how the cell reads.
 */
export function isPlainNumberDisplay(text: string): boolean {
	const core = stripInlineMarkdown(stripObsidianComments(text)).trim();
	if (stripCurrencyName(core) !== core) return false;
	if (PERCENT_MARK.test(core) || CURRENCY_MARK.test(core)) return false;
	return !/^\(.*\)$/.test(core);
}

/**
 * Half a unit in the last decimal place a displayed number carries: how far a computed value may
 * be from the number the display reads back as and still be the same display.
 *
 * `33.33%` is the two-decimal percent display of anything from 0.33325 to 0.33335, so a
 * recalculation must not overwrite it with the globally rounded `0` (#26). Plain numbers have no
 * precision of their own — the caller keeps its exactness guard for them — so this is meant for
 * percent, currency and accounting displays, where a person chose the format and its decimals.
 * Returns 0 when the text carries no fixed last digit to round against.
 */
export function displayRoundingTolerance(text: string, opts: NumberParseOptions = {}): number {
	let s = stripInlineMarkdown(stripObsidianComments(text)).trim();
	if (s === "") return 0;
	s = stripCurrencyName(s);
	let scale = 1;
	if (s.endsWith("%")) {
		scale = 0.01;
		s = s.slice(0, -1);
	} else if (s.endsWith("\u2030")) {
		scale = 0.001;
		s = s.slice(0, -1);
	}
	s = s.replace(SPACES, "").replace(CURRENCY, "");
	if (s.startsWith("(") && s.endsWith(")")) s = s.slice(1, -1);
	if (s === "" || /[eE]/.test(s)) return 0;
	const decSep = resolveDecimalSeparator(s, opts.locale);
	if (!groupingIsValid(s, decSep)) return 0;
	const cut = s.lastIndexOf(decSep);
	const fraction = cut === -1 ? "" : s.slice(cut + 1);
	if (!/^\d*$/.test(fraction)) return 0;
	return (10 ** -fraction.length * scale) / 2;
}

/** The decimal range the settings tab and the Format numbers panel share. */
export const MAX_DECIMALS = 8;

export function clampDecimals(value: number): number {
	const rounded = Number.isFinite(value) ? Math.round(value) : 0;
	return Math.max(0, Math.min(MAX_DECIMALS, rounded));
}

/**
 * A date as this plugin writes it: `YYYY-MM-DD`, optionally with a time.
 *
 * Excel has no date type — a date is a number with a style, and that is the whole problem this
 * solves. The note stores something a person can read, and a formula reads it back as the serial
 * number it was in the workbook, so `B2-A2` is still a number of days.
 */
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/** The Excel serial for an ISO date or date-time, or null when the text is not one. */
export function serialFromIsoDate(text: string): number | null {
	const m = ISO_DATE.exec(text.trim());
	if (m === null) return null;
	const year = Number.parseInt(m[1], 10);
	const month = Number.parseInt(m[2], 10);
	const day = Number.parseInt(m[3], 10);
	const hours = m[4] === undefined ? 0 : Number.parseInt(m[4], 10);
	const minutes = m[5] === undefined ? 0 : Number.parseInt(m[5], 10);
	const seconds = m[6] === undefined ? 0 : Number.parseInt(m[6], 10);
	const midnight = Date.UTC(year, month - 1, day);
	const check = new Date(midnight);
	if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
	if (hours > 23 || minutes > 59 || seconds > 59) return null;
	// 1970-01-01 is day 25569 of Excel's 1900 system, which is off by the leap year it wrongly
	// believes in; every date this plugin writes is far past that, so the shortcut is exact.
	return midnight / 86_400_000 + 25569 + (hours * 3600 + minutes * 60 + seconds) / 86_400;
}

/** The date part of a serial as `YYYY-MM-DD`. */
export function isoDateFromSerial(serial: number): string {
	const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000);
	const year = date.getUTCFullYear();
	const month = `${date.getUTCMonth() + 1}`.padStart(2, "0");
	const day = `${date.getUTCDate()}`.padStart(2, "0");
	return `${year}-${month}-${day}`;
}

/** The time of day a serial's fraction stands for, or null when it is midnight. */
export function isoTimeFromSerial(serial: number): string | null {
	const total = Math.round((serial - Math.floor(serial)) * 86_400);
	if (total === 0) return null;
	const hours = `${Math.floor(total / 3600)}`.padStart(2, "0");
	const minutes = `${Math.floor((total % 3600) / 60)}`.padStart(2, "0");
	const seconds = total % 60;
	return seconds === 0 ? `${hours}:${minutes}` : `${hours}:${minutes}:${`${seconds}`.padStart(2, "0")}`;
}

/** A serial as the text a cell holds: `2023-03-15`, or `2023-03-15 14:30`. */
export function isoFromSerial(serial: number): string {
	const time = isoTimeFromSerial(serial);
	return time === null ? isoDateFromSerial(serial) : `${isoDateFromSerial(serial)} ${time}`;
}

export interface NumberParseOptions {
	/**
	 * The language tag the grid reads numbers in. A lone separator this locale groups with is read
	 * as grouping, so `1,234` in `en-US` is 1234 — the form past versions wrote for 2500 and a
	 * human still types. `''` asks for the host locale, exactly as `formatNumber` does; leaving
	 * the field out keeps the settings-free reading.
	 */
	locale?: string;
}

/** The parser options a grid's number settings stand for; writer and parser must get the same locale. */
export function numberOptions(settings: { readonly numberLocale: string }): NumberParseOptions {
	return { locale: settings.numberLocale };
}

/**
 * Parses a cell into a number, or returns `null` when the cell is not numeric.
 *
 * Separator disambiguation:
 * - both `,` and `.` present -> the rightmost one is the decimal separator;
 * - one separator, appearing more than once -> grouping (`1.234.567`);
 * - one separator, appearing once -> the locale decides which mark groups thousands: `1,234` is
 *   1234 in `en-US` and 1.234 in `cs-CZ`. Without a locale hint it is decimal, which is what a
 *   Czech user typed before the locale reached the parser.
 */
export function parseNumber(text: string, opts: NumberParseOptions = {}): number | null {
	let s = stripInlineMarkdown(stripObsidianComments(text));
	if (s === "") return null;
	s = stripCurrencyName(s);

	let percent = false;
	if (s.endsWith("%")) {
		percent = true;
		s = s.slice(0, -1);
	}

	s = s.replace(SPACES, "").replace(CURRENCY, "");
	if (s === "") return null;

	// Accounting negatives: (1 234,56)
	let negate = false;
	if (s.startsWith("(") && s.endsWith(")")) {
		negate = true;
		s = s.slice(1, -1);
	}

	const decSep = resolveDecimalSeparator(s, opts.locale);
	// `07.07.2026` is a date, not 07072026. A separator is only dropped as grouping when the digit
	// runs it separates really are thousands groups.
	if (!groupingIsValid(s, decSep)) return null;
	if (decSep === ",") s = s.split(".").join("").replace(",", ".");
	else s = s.split(",").join("");

	if (!NUMERIC_CORE.test(s)) return null;
	let n = Number.parseFloat(s);
	if (!Number.isFinite(n)) return null;
	if (percent) n /= 100;
	if (negate) n = -n;
	return n;
}

/**
 * True when `sep` separates thousands groups the way a number writes them: one to three digits,
 * then groups of exactly three.
 *
 * This is what keeps `07.07.2026`, `1.2.3` and `10.000.5` out of the numeric path. Without it a
 * dotted date exports to Excel as the integer 07072026 (§14).
 */
function groupsThousands(text: string, sep: string): boolean {
	const groups = text.replace(/^[+-]/, "").split(sep);
	if (groups.length < 2) return false;
	// `Intl` never writes a leading zero in a grouped number, so `0,234` is a decimal typed with
	// the other mark, not 234.
	if (!/^[1-9]\d{0,2}$/.test(groups[0])) return false;
	if (groups.slice(1).every((group) => /^\d{3}$/.test(group))) return true;
	// `en-IN` groups the last three digits, then pairs (`12,34,567`). Only commas: a dotted run is
	// a date far more often than an Indian number, and a date still fails on its four-digit year.
	return (
		sep === "," &&
		/^[1-9]\d?$/.test(groups[0]) &&
		groups.slice(1, -1).every((group) => /^\d{2}$/.test(group)) &&
		/^\d{3}$/.test(groups[groups.length - 1])
	);
}

/** True when the grouping separator, if present at all, groups thousands and never splits the fraction. */
function groupingIsValid(s: string, decSep: "," | "."): boolean {
	const groupSep = decSep === "," ? "." : ",";
	if (!s.includes(groupSep)) return true;
	const body = s.replace(/^[+-]/, "");
	const cut = body.indexOf(decSep);
	const integer = cut === -1 ? body : body.slice(0, cut);
	const fraction = cut === -1 ? "" : body.slice(cut + 1);
	if (fraction.includes(groupSep)) return false;
	return groupsThousands(integer, groupSep);
}

function countSeparator(text: string, sep: string): number {
	return text.split(sep).length - 1;
}

interface LocaleSeparators {
	/** The decimal separator `Intl` writes for the locale, when it is one the parser understands. */
	decimal: "," | "." | null;
	/** The grouping separator, or null when it is a space (stripped earlier) or unknown. */
	group: "," | "." | null;
}

const LOCALE_SEPARATORS = new Map<string, LocaleSeparators | null>();

/**
 * The separators `Intl` writes for a language tag, or null when the tag is unusable.
 *
 * `''` asks for the host locale, the same way `formatNumber` does; a tag `Intl` rejects falls back
 * to the auto heuristics instead of throwing in the middle of a recalculation. Cached because a
 * recalculation parses every cell of the table.
 */
function localeSeparators(locale: string): LocaleSeparators | null {
	const cached = LOCALE_SEPARATORS.get(locale);
	if (cached !== undefined) return cached;
	let separators: LocaleSeparators | null;
	try {
		const parts = new Intl.NumberFormat(locale === "" ? undefined : locale).formatToParts(1_234_567.89);
		const pick = (type: "decimal" | "group"): "," | "." | null => {
			const value = parts.find((part) => part.type === type)?.value;
			return value === "," || value === "." ? value : null;
		};
		separators = { decimal: pick("decimal"), group: pick("group") };
	} catch {
		separators = null;
	}
	LOCALE_SEPARATORS.set(locale, separators);
	return separators;
}

/**
 * Picks the separator this text uses as its decimal point.
 *
 * The text speaks first when it can: two kinds of separator mean the rightmost is the decimal one,
 * and a repeated separator is grouping. A single separator is grouping only when it is the mark the
 * locale groups with and frames exactly a thousands group; otherwise it is a decimal point, even
 * when it is the other mark than the locale's (`1.5` in `cs-CZ`, `1,5` in `en-US`). With no locale
 * hint a lone separator stays a decimal, the reading `1,234` had before the locale got here.
 */
function resolveDecimalSeparator(s: string, locale?: string): "," | "." {
	const commas = countSeparator(s, ",");
	const dots = countSeparator(s, ".");

	// Two marks, one convention: the rightmost is the decimal separator in every layout.
	if (commas > 0 && dots > 0) return s.lastIndexOf(",") > s.lastIndexOf(".") ? "," : ".";
	if (locale !== undefined) {
		const separators = localeSeparators(locale);
		const lone = commas + dots === 1 ? (commas === 1 ? "," : ".") : null;
		if (separators !== null && lone !== null && lone === separators.group && groupsThousands(s, lone)) {
			return separators.decimal ?? (lone === "," ? "." : ",");
		}
	}
	// Nothing to go on: a repeated separator is grouping, a lone one is a decimal point.
	if (commas > 1) return ".";
	if (dots > 1) return ",";
	if (commas === 1) return ",";
	return ".";
}

/** True when the cell holds something a `SUM` would count. */
export function isNumeric(text: string, opts?: NumberParseOptions): boolean {
	return parseNumber(text, opts) !== null;
}

function render(value: number, decimals: number, locale: string | undefined, grouping: boolean): string {
	const d = Math.max(0, Math.min(10, Math.round(decimals)));
	try {
		return new Intl.NumberFormat(locale && locale.length > 0 ? locale : undefined, {
			minimumFractionDigits: d,
			maximumFractionDigits: d,
			useGrouping: grouping,
		}).format(value);
	} catch {
		return value.toFixed(d);
	}
}

/**
 * Formats a computed result for a cell.
 *
 * No thousands separators: the note stores text, and a grouped number is a locale-dependent form
 * the parser would have to guess back. `2500` and `1234,56` read the same wherever the note is
 * opened, and a human who wants grouping has **Format numbers** for that.
 *
 * `locale` empty means "follow the host"; it only decides the decimal mark.
 */
export function formatStoredNumber(value: number, decimals: number, locale?: string): string {
	return render(value, decimals, locale, false);
}

/**
 * The stored form the opt-in writes: grouped, with fixed decimal places.
 *
 * Only `formatStoredResult` should call this. The note then depends on the locale: `2,500` is 2.5
 * under `de-DE`. That is the trade the option asks for (decision 51).
 */
export function formatStoredNumberFormatted(value: number, decimals: number, locale?: string): string {
	return render(value, decimals, locale, true);
}

/** Formats a number for display only (status bar, dialogs), grouped for readability. */
export function formatNumber(value: number, decimals: number, locale?: string): string {
	return render(value, decimals, locale, true);
}

/**
 * Rewrites a bare number with the locale's thousands separators, for display only: `2500` becomes
 * `2,500`, and `1234,56` becomes `1 234,56` in `cs-CZ`. The decimal mark and the fraction digits
 * stay exactly as typed.
 *
 * Returns null when the text is not a plain, ungrouped number — a percentage, a currency, a date,
 * or a value that is already grouped (`1,234`) would change meaning or be grouped twice. A decimal
 * mark that is not the locale's is refused too: `1.234` is a grouping in `de-DE` and a decimal
 * elsewhere, and the display must not decide which.
 */
export function groupThousandsText(text: string, locale?: string): string | null {
	const m = /^([+-]?)(0|[1-9]\d*)(?:([.,])(\d+))?$/.exec(text.trim());
	if (m === null) return null;
	const sign = m[1];
	const integer = m[2];
	const mark = m[3];
	const fraction = m[4];
	if (mark !== undefined) {
		const separators = localeSeparators(locale ?? "");
		if (separators === null || separators.decimal !== mark) return null;
		// `1,234` and `1.234` are grouped values; re-reading them here would guess their locale.
		if (groupsThousands(text.trim(), mark)) return null;
	}
	const value = Number(integer);
	if (!Number.isSafeInteger(value)) return null;
	try {
		const grouped = new Intl.NumberFormat(locale && locale.length > 0 ? locale : undefined, {
			useGrouping: true,
			maximumFractionDigits: 0,
		}).format(value);
		return `${sign}${grouped}${mark ?? ""}${fraction ?? ""}`;
	} catch {
		return null;
	}
}

/** Compact form for the status bar, where trailing zeros are noise. */
export function formatCompact(value: number, locale?: string): string {
	try {
		return new Intl.NumberFormat(locale && locale.length > 0 ? locale : undefined, {
			maximumFractionDigits: 6,
			useGrouping: true,
		}).format(value);
	} catch {
		return String(value);
	}
}
