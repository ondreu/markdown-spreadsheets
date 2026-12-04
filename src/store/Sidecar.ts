import type { Plugin } from "obsidian";
import type { Anchor } from "../file/AnchorResolver";
import { DEFAULT_SETTINGS, type MarkdownSpreadsheetsSettings } from "../settings";
import { clampDecimals } from "../model/numbers";

/**
 * Purely cosmetic per-table state (§8.4).
 *
 * None of this can live in the note, because GFM has nowhere to put it. Losing it degrades
 * the view, never the data — the note stays fully readable without it.
 */
export interface TableLayout {
	/** Dense per column; a shorter array means the remaining columns use the default. */
	colWidths: number[];
	/** Sparse map keyed by row index — most rows use the default height (§8.4). */
	rowHeights: Record<string, number>;
	wrapCols: number[];
	frozenRows: number;
	frozenCols: number;
	/** Per-table override of the global default row height. */
	rowHeightDefault?: number;
	/** Columns hidden in the grid only; they are still written to the note. */
	hiddenCols?: number[];
	/** Grid zoom, 1 = 100 %. */
	zoom?: number;
	/** Where the grid was left, restored on the next open. */
	view?: { scrollTop: number; scrollLeft: number; row: number; col: number };
}

/**
 * Last values of the Format numbers panel.
 *
 * UI state, deliberately outside the note: it says how the human last chose to format, never what
 * a cell means. Losing it costs a few keystrokes, not data (decision 50).
 */
export interface NumberFormatDefaults {
	style: "number" | "percent" | "currency";
	decimals: number;
	grouping: boolean;
	currency: string;
}

/**
 * Why a version was recorded. `opened` is the table as it stood when the grid was opened, `saved`
 * is a write back, `unsaved` is a grid closed in manual save mode with changes never written.
 * Entries from before this field existed are read as `saved`.
 */
export type BackupSource = "opened" | "saved" | "unsaved";

export interface BackupEntry {
	/** Epoch millis. */
	at: number;
	text: string;
	source?: BackupSource;
}

export interface PluginData {
	settings: MarkdownSpreadsheetsSettings;
	/** Last values of the Format numbers panel; UI state, never part of a note (decision 50). */
	numberFormatDefaults?: NumberFormatDefaults;
	tables: Record<string, TableLayout>;
	anchors: Record<string, Anchor>;
	backups: Record<string, BackupEntry[]>;
	/** Consecutive layer-2 failures per file, used to gate the layer-3 offer (§7). */
	anchorFailures: Record<string, number>;
}

export const MAX_BACKUPS = 10;

/** Writes closer together than this share one backup slot. Two minutes of editing is one version. */
export const BACKUP_COALESCE_MS = 120_000;

export function defaultLayout(): TableLayout {
	return {
		colWidths: [],
		rowHeights: {},
		wrapCols: [],
		hiddenCols: [],
		// Row 0 is the markdown header, so freezing it is the sane default (§9).
		frozenRows: 1,
		frozenCols: 0,
	};
}

const EMPTY_DATA: PluginData = {
	settings: DEFAULT_SETTINGS,
	tables: {},
	anchors: {},
	backups: {},
	anchorFailures: {},
};

/**
 * Persistence through `loadData()` / `saveData()`.
 *
 * Never a hand-built path into `.obsidian` — that is what `hardcoded-config-path` (§15.2)
 * forbids, and it would break for anyone with a custom config directory.
 */
export class Sidecar {
	private data: PluginData = structuredCloneData(EMPTY_DATA);
	private saveTimer: number | null = null;

	constructor(private readonly plugin: Plugin) {}

	async load(): Promise<void> {
		const raw = (await this.plugin.loadData()) as Partial<PluginData> | null;
		const merged = Object.assign({}, EMPTY_DATA, raw ?? {});
		merged.settings = Object.assign({}, DEFAULT_SETTINGS, raw?.settings ?? {});
		merged.numberFormatDefaults = readNumberFormatDefaults(raw?.numberFormatDefaults, merged.settings.defaultDecimals);
		merged.tables = Object.assign({}, {}, raw?.tables ?? {});
		merged.anchors = Object.assign({}, {}, raw?.anchors ?? {});
		merged.backups = Object.assign({}, {}, raw?.backups ?? {});
		merged.anchorFailures = Object.assign({}, {}, raw?.anchorFailures ?? {});
		this.data = merged;
	}

	get settings(): MarkdownSpreadsheetsSettings {
		return this.data.settings;
	}

	async saveNow(): Promise<void> {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		await this.plugin.saveData(this.data);
	}

	/**
	 * Coalesced write. Dragging a column border fires on every mouse move, and each of those
	 * would otherwise be a full plugin-data write (§8.5/4).
	 */
	queueSave(delayMs = 300): void {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = null;
			void this.plugin.saveData(this.data);
		}, delayMs);
	}

	hasLayout(key: string): boolean {
		return this.data.tables[key] !== undefined;
	}

	getLayout(key: string): TableLayout {
		const stored = this.data.tables[key];
		// 0.15 stored a per-table copy of `defaultDecimals` and never updated it. The setting is
		// the single source now (decision 50); drop it from the data too, not just the copy, so
		// the next save clears it on disk.
		if (stored !== undefined) delete (stored as unknown as Record<string, unknown>).decimals;
		const layout = Object.assign({}, defaultLayout(), stored ?? {});
		// Stored objects predate later fields, and a corrupt array would break rendering.
		if (!Array.isArray(layout.colWidths)) layout.colWidths = [];
		if (!Array.isArray(layout.wrapCols)) layout.wrapCols = [];
		if (!Array.isArray(layout.hiddenCols)) layout.hiddenCols = [];
		if (typeof layout.rowHeights !== "object" || layout.rowHeights === null) layout.rowHeights = {};
		return layout;
	}

	get numberFormatDefaults(): NumberFormatDefaults | undefined {
		return this.data.numberFormatDefaults;
	}

	setNumberFormatDefaults(defaults: NumberFormatDefaults): void {
		this.data.numberFormatDefaults = defaults;
		this.queueSave();
	}

	setLayout(key: string, layout: TableLayout): void {
		this.data.tables[key] = layout;
		this.queueSave();
	}

	getAnchor(key: string): Anchor | undefined {
		return this.data.anchors[key];
	}

	setAnchor(key: string, anchor: Anchor): void {
		this.data.anchors[key] = anchor;
		this.queueSave();
	}

	listAnchors(): Array<{ key: string; anchor: Anchor }> {
		return Object.entries(this.data.anchors).map(([key, anchor]) => ({ key, anchor }));
	}

	/**
	 * Keeps the last {@link MAX_BACKUPS} serialized versions of a region (§13.2).
	 *
	 * Autosave writes 800 ms after a keystroke, so appending blindly filled the list with ten
	 * versions of the same minute and pushed out everything worth going back to. Writes inside
	 * {@link BACKUP_COALESCE_MS} of the newest entry replace it instead of adding one, which keeps
	 * the ten slots spread over the session. The entry keeps its original timestamp: it is still
	 * "the state as of when this burst of editing started".
	 *
	 * Only a write coalesces into a write. The version recorded when the table was opened is the
	 * one a person most often wants back — "what it was before I started" — and coalescing used
	 * to overwrite it with the first autosave, 800 ms after the first keystroke.
	 */
	pushBackup(key: string, text: string, at: number, source: BackupSource = "saved"): void {
		const list = this.data.backups[key] ?? [];
		const newest = list.length > 0 ? list[list.length - 1] : null;
		if (newest && newest.text === text) return;
		const newestSource = newest?.source ?? "saved";
		const coalesce =
			newest !== null &&
			source === "saved" &&
			newestSource === "saved" &&
			at - newest.at < BACKUP_COALESCE_MS &&
			at >= newest.at;
		if (newest && coalesce) newest.text = text;
		else list.push({ at, text, source });
		const cap = Math.max(1, Math.min(100, Math.round(this.data.settings.maxBackups || MAX_BACKUPS)));
		while (list.length > cap) list.shift();
		this.data.backups[key] = list;
		this.queueSave();
	}

	getBackups(key: string): BackupEntry[] {
		return (this.data.backups[key] ?? []).slice().reverse();
	}

	noteAnchorFailure(path: string): number {
		const n = (this.data.anchorFailures[path] ?? 0) + 1;
		this.data.anchorFailures[path] = n;
		this.queueSave();
		return n;
	}

	clearAnchorFailures(path: string): void {
		if (this.data.anchorFailures[path] === undefined) return;
		delete this.data.anchorFailures[path];
		this.queueSave();
	}

	/**
	 * Follows a renamed or moved file.
	 *
	 * Sidecar keys embed the path, so without this every rename silently resets column widths
	 * and orphans the backups for that table (§8.4).
	 */
	handleRename(oldPath: string, newPath: string): void {
		const remap = (prefixOld: string, prefixNew: string, bucket: Record<string, unknown>) => {
			for (const key of Object.keys(bucket)) {
				if (key === prefixOld || key.startsWith(prefixOld + "::")) {
					const next = prefixNew + key.slice(prefixOld.length);
					bucket[next] = bucket[key];
					delete bucket[key];
				}
			}
		};
		remap(oldPath, newPath, this.data.tables);
		remap(oldPath, newPath, this.data.backups);
		remap(oldPath, newPath, this.data.anchors);
		for (const [key, anchor] of Object.entries(this.data.anchors)) {
			if (anchor.path === oldPath) this.data.anchors[key] = Object.assign({}, anchor, { path: newPath });
		}
		if (this.data.anchorFailures[oldPath] !== undefined) {
			this.data.anchorFailures[newPath] = this.data.anchorFailures[oldPath];
			delete this.data.anchorFailures[oldPath];
		}
		this.queueSave();
	}

	/** Drops cosmetic state for a file that no longer exists. Backups are kept on purpose. */
	handleDelete(path: string): void {
		for (const key of Object.keys(this.data.tables)) {
			if (key === path || key.startsWith(path + "::")) delete this.data.tables[key];
		}
		delete this.data.anchorFailures[path];
		this.queueSave();
	}
}

/** Reads the panel's remembered values, repairing anything a hand-edited data file left behind. */
function readNumberFormatDefaults(value: unknown, fallbackDecimals: number): NumberFormatDefaults | undefined {
	if (typeof value !== "object" || value === null) return undefined;
	const raw = value as Partial<NumberFormatDefaults>;
	const style = raw.style === "percent" || raw.style === "currency" ? raw.style : "number";
	const decimals = typeof raw.decimals === "number" && Number.isFinite(raw.decimals) ? clampDecimals(raw.decimals) : clampDecimals(fallbackDecimals);
	const currency =
		typeof raw.currency === "string" && raw.currency.trim() !== "" ? raw.currency.trim().toUpperCase() : "CZK";
	return { style, decimals, grouping: raw.grouping === true, currency };
}

function structuredCloneData(data: PluginData): PluginData {
	return JSON.parse(JSON.stringify(data)) as PluginData;
}
