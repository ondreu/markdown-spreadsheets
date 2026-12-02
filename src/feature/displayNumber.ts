import { groupThousandsText } from "../model/numbers";
import { peelInline } from "./ops";

/**
 * The text a grid cell draws when thousands grouping is on.
 *
 * The model keeps `2500`; grouping is presentation, so this runs on the visible head of the cell
 * only and returns the raw text untouched whenever the cell is not a plain number. Comments are
 * trailing (`2500 %%=A1%%`, `**2500** %%cf …%%`), so the number is everything before the first
 * `%%`; emphasis around it is peeled for the test and left in place by the replacement.
 */
export function groupForDisplay(raw: string, locale?: string): string {
	const cut = raw.indexOf("%%");
	const head = cut === -1 ? raw : raw.slice(0, cut);
	const tail = cut === -1 ? "" : raw.slice(cut);
	const peeled = peelInline(head);
	// Nothing inside a code span is markup or a number to reformat.
	if (peeled.layers.includes("`")) return raw;
	const grouped = groupThousandsText(peeled.inner, locale);
	if (grouped === null || grouped === peeled.inner) return raw;
	return head.replace(peeled.inner, grouped) + tail;
}
