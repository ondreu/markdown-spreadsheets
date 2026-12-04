import { clampDecimals, formatStoredNumber, formatStoredNumberFormatted } from "../model/numbers";

export interface StoredResultOptions {
	decimals: number;
	locale: string;
	/**
	 * Write the configured number format into the cell: thousands grouping and the fixed decimal
	 * places, including trailing zeros. Off keeps the plain, locale-independent form.
	 */
	formatted: boolean;
}

/**
 * The text a computed value is stored as.
 *
 * The default is the plain form decision 48 chose: `2500`, `1234,56` — the same number wherever
 * the note is opened. The opt-in writes the configured format as a whole, because grouping without
 * the decimal places (or the other way around) would be neither the plain form nor the configured
 * one. It is never on by default, and it only applies with an explicit locale (decision 51).
 */
export function formatStoredResult(value: number, opts: StoredResultOptions): string {
	const decimals = clampDecimals(opts.decimals);
	if (opts.formatted && opts.locale.trim() !== "") {
		return formatStoredNumberFormatted(value, decimals, opts.locale);
	}
	return Number.isInteger(value)
		? formatStoredNumber(value, 0, opts.locale)
		: formatStoredNumber(value, decimals, opts.locale);
}
