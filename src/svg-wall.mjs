import {
	FEATURED_THRESHOLD, normalizeTierLabelAlign, PLATFORMS, TIER_PRESETS,
} from "./config.mjs";
import {
	buildM3EShape, escapeXml, estimatePixelWidth, firstInitial,
	sanitizeHttpUrl, truncateLabel, truncateToPixelWidth, validateDataUri,
} from "./svg-shapes.mjs";
import { renderWallStyle } from "./svg-styles.mjs";

const FEATURED_SHAPES = Object.freeze(["cookie9", "flower", "softBurst", "clover4"]);

const mkPreset = ([avatar_size, cell_w, cell_h, cols, featured, max_chars, show_labels]) =>
	Object.freeze({ avatar_size, cell_w, cell_h, cols, featured, max_chars, show_labels });

const buildPresetMap = (rows) =>
	Object.freeze(Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, mkPreset(v)])));

const COMPACT_PRESETS = buildPresetMap({
	xl: [76, 112, 106, 4, true, 14, true], lg: [64, 96, 92, 5, true, 13, true],
	md: [54, 84, 82, 6, true, 11, true], base: [46, 58, 58, 9, false, 11, false],
	sm: [42, 54, 54, 9, false, 10, false], xs: [36, 48, 48, 10, false, 10, false],
});

const isRenderable = (s) =>
	Boolean(s && typeof s === "object" && (String(s.login || "").trim() || String(s.name || "").trim()));

const fmtCoord = (n) => {
	const r = Math.round(n * 10) / 10;
	return Number.isInteger(r) ? String(r) : r.toFixed(1);
};
const posFinite = (v) => (v != null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
const posInt = (v) => (v != null && Number.isFinite(Math.trunc(Number(v))) && Math.trunc(Number(v)) >= 1 ? Math.trunc(Number(v)) : null);

export function sortSponsors(sponsors) {
	return [...(sponsors || [])].sort(
		(a, b) =>
			Number(Boolean(a.is_past)) - Number(Boolean(b.is_past)) ||
			Number(Boolean(a.is_one_time)) - Number(Boolean(b.is_one_time)) ||
			b.monthly_dollars - a.monthly_dollars ||
			String(a.login || "").toLowerCase().localeCompare(String(b.login || "").toLowerCase()) ||
			String(a.name || "").toLowerCase().localeCompare(String(b.name || "").toLowerCase()),
	);
}

export function renderEmptySvg() {
	return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" width="1" height="1" role="img" aria-label="Sponsors"></svg>\n';
}

function matchesTier(sponsor, tier) {
	if (tier.monthlyDollars < 0) return sponsor.is_past;
	if (sponsor.is_past) return false;
	if (tier.isOneTime === true) return sponsor.is_one_time && sponsor.monthly_dollars >= tier.monthlyDollars;
	if (tier.isOneTime === false) return !sponsor.is_one_time && sponsor.monthly_dollars >= tier.monthlyDollars;
	return !(tier.monthlyDollars > 0 && sponsor.is_one_time) && sponsor.monthly_dollars >= tier.monthlyDollars;
}

function normalizeTierPreset(rawTier, presetName) {
	const base = Object.hasOwn(TIER_PRESETS, presetName) ? TIER_PRESETS[presetName] : TIER_PRESETS.base;
	const ov = {
		avatar_size: posFinite(rawTier.avatar_size),
		show_labels: rawTier.show_labels != null ? Boolean(rawTier.show_labels) : null,
		cols: posInt(rawTier.cols),
		cell_w: posFinite(rawTier.cell_w),
		cell_h: posFinite(rawTier.cell_h),
		max_chars: posInt(rawTier.max_chars),
		featured: rawTier.featured != null ? Boolean(rawTier.featured) : null,
	};
	return { ...base, preset_name: presetName, ...Object.fromEntries(Object.entries(ov).filter(([, v]) => v != null)), _overrides: ov };
}

export function resolveTierGroups(sponsors, { featuredThreshold = FEATURED_THRESHOLD, tiers = null } = {}) {
	const valid = (sponsors || []).filter(isRenderable);
	const rawThreshold = Number(featuredThreshold);
	const threshold = Number.isFinite(rawThreshold) ? rawThreshold : FEATURED_THRESHOLD;
	if (!Array.isArray(tiers) || !tiers.length) {
		return [
			["Featured sponsors", valid.filter((s) => !s.is_past && !s.is_one_time && s.monthly_dollars >= threshold), "lg", "feat", false],
			["Sponsors", valid.filter((s) => !s.is_past && (s.is_one_time || s.monthly_dollars < threshold)), "base", "std", false],
			["Past sponsors", valid.filter((s) => s.is_past), "xs", "past", true],
		]
			.filter(([, items]) => items.length > 0)
			.map(([title, items, presetName, clipPrefix, isPast]) => ({
				title, items, preset: { ...TIER_PRESETS[presetName], preset_name: presetName }, clipPrefix, isPast, isCustom: false,
			}));
	}
	const remaining = [...valid];
	const sortedTiers = tiers
		.filter((t) => t && typeof t === "object")
		.map((t, idx) => {
			const presetName = typeof t.preset === "string" && Object.hasOwn(TIER_PRESETS, t.preset) ? t.preset : "base";
			const rawDollars = Number(t.monthlyDollars ?? t.monthly_dollars ?? 0);
			const monthlyDollars = Number.isFinite(rawDollars) ? rawDollars : 0;
			return {
				title: t.title || `Tier ${idx + 1}`, monthlyDollars, isOneTime: t.isOneTime ?? t.is_one_time ?? null,
				preset: normalizeTierPreset(t, presetName), clipPrefix: `tier${idx}`, isPast: monthlyDollars < 0, isCustom: Boolean(t.title),
			};
		})
		.sort((a, b) => b.monthlyDollars - a.monthlyDollars);

	const groups = [];
	for (const tier of sortedTiers) {
		const matched = [];
		for (let i = remaining.length - 1; i >= 0; i--) {
			if (matchesTier(remaining[i], tier)) matched.unshift(remaining.splice(i, 1)[0]);
		}
		if (matched.length) groups.push({ ...tier, items: sortSponsors(matched) });
	}
	return groups;
}

function resolveAdaptivePreset(group, { largeList, canvasCap, hasExplicitMaxWidth }) {
	const name = group.preset.preset_name || "base";
	const ov = group.preset._overrides || {};
	const table = largeList ? COMPACT_PRESETS : TIER_PRESETS;
	const base = Object.hasOwn(table, name) ? table[name] : table.base;

	const featured = ov.featured ?? base.featured;
	const showLabels = ov.show_labels ?? (base.show_labels !== false && !(largeList && !featured));
	const avatarSize = ov.avatar_size ?? base.avatar_size;
	let cellW = ov.cell_w ?? base.cell_w;
	let cellH = ov.cell_h ?? base.cell_h;
	let maxChars = ov.max_chars ?? base.max_chars;
	if (ov.avatar_size != null || ov.show_labels != null) {
		if (!showLabels) {
			const pad = Math.max(10, Math.round(avatarSize * 0.24));
			cellW = ov.cell_w ?? avatarSize + pad;
			cellH = ov.cell_h ?? avatarSize + pad;
		} else {
			cellW = ov.cell_w ?? Math.max(base.cell_w, avatarSize + Math.max(24, Math.round(avatarSize * 0.35)));
			cellH = ov.cell_h ?? Math.max(base.cell_h, avatarSize + 30);
			maxChars = ov.max_chars ?? Math.max(8, Math.floor((cellW - 10) / 6.5));
		}
	}
	const maxCols = Math.max(1, Math.floor((canvasCap - 32) / cellW));
	const autoFill = !showLabels && ov.cols == null && (hasExplicitMaxWidth || ov.avatar_size != null);
	const requested = Math.max(1, ov.cols ?? (autoFill ? maxCols : Math.min(base.cols, maxCols)));
	const cols = hasExplicitMaxWidth ? Math.max(1, Math.min(requested, maxCols)) : requested;
	return { avatar_size: avatarSize, cell_w: cellW, cell_h: cellH, cols, featured, max_chars: maxChars, show_labels: showLabels };
}

function buildAvatarShapeDef(shapeKey, clipPrefix, avatarSize, featured) {
	const r = avatarSize / 2;
	const shapeId = `${clipPrefix}-${shapeKey}`;
	const clipId = `clip-${clipPrefix}-${shapeKey}`;
	const geomEl = featured
		? `<path d="${buildM3EShape(shapeKey, 0, 0, r)}" />`
		: `<rect x="${(-r).toFixed(1)}" y="${(-r).toFixed(1)}" width="${avatarSize}" height="${avatarSize}" rx="${avatarSize >= 46 ? 16 : 12}" />`;
	const clipGeomEl = featured ? `<circle cx="0" cy="0" r="${Math.max(8, r - 3).toFixed(1)}" />` : geomEl;
	return { shapeId, clipId, defEl: geomEl.replace(/^<(\w+)/, `<$1 id="${shapeId}"`), clipEl: `<clipPath id="${clipId}">${clipGeomEl}</clipPath>` };
}

function renderTierHeading(heading, y, width, tierLabelAlign) {
	const maxPillW = Math.max(68, width - 32);
	const safeHeading = truncateToPixelWidth(heading, maxPillW - 30, 12, true);
	const pillW = Math.min(maxPillW, Math.max(68, Math.round(estimatePixelWidth(safeHeading, 12, true) + 30)));
	const pillX = tierLabelAlign === "left" ? 16 : (width - pillW) / 2;
	return {
		lines: [
			`  <rect class="tier-pill" x="${pillX.toFixed(1)}" y="${y}" width="${pillW}" height="28" rx="14" />`,
			`  <text class="font tier-heading" x="${(pillX + pillW / 2).toFixed(1)}" y="${y + 18}" text-anchor="middle">${escapeXml(safeHeading)}</text>`,
		],
		nextY: y + 44,
	};
}

function renderAvatarGraphic(sponsor, validUri, shapeDef, spinClass, { avatarSize, r, featured }) {
	const ringCls = featured ? "avatar-ring-featured" : "avatar-ring";
	if (validUri) {
		const negR = fmtCoord(-r);
		const img = `<image x="${negR}" y="${negR}" width="${avatarSize}" height="${avatarSize}" href="${validUri}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${shapeDef.clipId})"/>`;
		return featured ? `<use href="#${shapeDef.shapeId}" class="${ringCls} ${spinClass}"/>${img}` : img;
	}
	const badgeCls = featured ? `${ringCls} ${spinClass}` : "avatar-fallback";
	const initCls = featured ? "avatar-initial-featured" : "avatar-initial";
	return `<use href="#${shapeDef.shapeId}" class="${badgeCls}"/><text class="${initCls}" y="${fmtCoord(Math.trunc(avatarSize * 0.4) * 0.35)}">${escapeXml(firstInitial(sponsor.name || sponsor.login))}</text>`;
}

function renderSponsorCell(sponsor, cx, cy, validUri, shapeDef, spinClass, ctx) {
	const escLogin = escapeXml(sponsor.login);
	const escName = escapeXml(sponsor.name || sponsor.login);
	const escUrl = escapeXml(sanitizeHttpUrl(sponsor.url));
	const tooltip =
		sponsor.platform === PLATFORMS.KOFI && sponsor.login.toLowerCase() === sponsor.name.toLowerCase()
			? `${escName} (Ko-fi)`
			: escLogin ? `${escName} (@${escLogin})` : escName;
	const graphic = renderAvatarGraphic(sponsor, validUri, shapeDef, spinClass, ctx);
	const labelSvg = ctx.showLabels
		? `<text class="${ctx.featured ? "sponsor-name" : "sponsor-login"}" y="${fmtCoord(ctx.r + (ctx.featured ? 17 : 16))}">${escapeXml(truncateLabel(ctx.featured ? sponsor.name || sponsor.login : sponsor.login || sponsor.name, ctx.labelMax))}</text>`
		: "";
	const translate = `transform="translate(${fmtCoord(cx)},${fmtCoord(cy)})"`;
	const inner = `<g class="avatar-in">${graphic}${labelSvg}</g>`;
	return escUrl
		? `<a href="${escUrl}" target="_blank" ${translate}><title>${tooltip}</title>${inner}</a>`
		: `<g ${translate}><title>${tooltip}</title>${inner}</g>`;
}

function renderTierRow(rowItems, rowIdx, y, ctx) {
	const lines = [];
	const rowStartX = (ctx.width - rowItems.length * ctx.cellW) / 2;
	const delay = Math.min(250, (ctx.rowOffset + rowIdx) * ctx.step);
	if (delay > 0) lines.push(`  <g style="--d:${delay}ms">`);
	for (let colIdx = 0; colIdx < rowItems.length; colIdx++) {
		const sponsor = rowItems[colIdx];
		const idx = rowIdx * ctx.safeCols + colIdx;
		const shapeKey = ctx.featured ? FEATURED_SHAPES[idx % FEATURED_SHAPES.length] : "rect";
		let shapeDef = ctx.shapeMap.get(shapeKey);
		if (!shapeDef) {
			shapeDef = buildAvatarShapeDef(shapeKey, ctx.safePrefix, ctx.avatarSize, ctx.featured);
			ctx.shapeMap.set(shapeKey, shapeDef);
		}
		const validUri = validateDataUri(sponsor.avatar_data_uri);
		if (validUri) ctx.clipSet.add(shapeKey);
		lines.push(renderSponsorCell(sponsor, rowStartX + colIdx * ctx.cellW + ctx.cellW / 2, y + ctx.r, validUri, shapeDef, idx % 2 === 0 ? "f-cw" : "f-ccw", ctx));
	}
	if (delay > 0) lines.push("  </g>");
	return lines;
}

export function renderTierSection(
	sponsors,
	{
		startY, width, avatarSize, cellW, cellH, cols, featured, heading, clipPrefix,
		maxChars = null, showLabels = true, tierLabelAlign = "center", rowOffset = 0, rowStep = null,
	},
) {
	const valid = (sponsors || []).filter(isRenderable);
	const safeCols = Math.max(1, Math.trunc(Number(cols) || 1));
	const safePrefix = String(clipPrefix || "tier").replace(/[^A-Za-z0-9_-]/g, "") || "tier";
	const defs = [];
	const body = [];
	let y = startY;
	if (heading) {
		const h = renderTierHeading(heading, y, width, normalizeTierLabelAlign(tierLabelAlign));
		body.push(...h.lines);
		y = h.nextY;
	}
	const rows = Math.ceil(valid.length / safeCols);
	const ctx = {
		width, cellW, safeCols, safePrefix, avatarSize, r: avatarSize / 2, featured, showLabels,
		labelMax: maxChars ?? (featured ? 14 : 12), rowOffset,
		step: rowStep ?? (rows > 1 ? Math.min(45, Math.floor(250 / (rows - 1))) : 0),
		shapeMap: new Map(), clipSet: new Set(),
	};
	body.push(`  <g font-size="${Math.trunc(avatarSize * 0.4)}">`);
	for (let rowIdx = 0; rowIdx < rows; rowIdx++) {
		body.push(...renderTierRow(valid.slice(rowIdx * safeCols, (rowIdx + 1) * safeCols), rowIdx, y, ctx));
		y += cellH;
	}
	body.push("  </g>");
	for (const [key, def] of ctx.shapeMap.entries()) {
		defs.push(`    ${def.defEl}`);
		if (ctx.clipSet.has(key)) defs.push(`    ${def.clipEl}`);
	}
	return [defs, body, y];
}

function planWallLayout(groups, { maxWidth }) {
	const totalSponsors = groups.reduce((acc, g) => acc + g.items.length, 0);
	const largeList = totalSponsors > 20 || groups.some((g) => !g.preset.featured && g.items.length > 12);
	const explicitCap = Number(maxWidth);
	const hasExplicitMaxWidth = maxWidth != null && Number.isFinite(explicitCap) && explicitCap >= 240;
	const canvasCap = hasExplicitMaxWidth ? explicitCap : largeList ? 560 : 520;

	const planned = groups.map((g) => {
		const preset = resolveAdaptivePreset(g, { largeList, canvasCap, hasExplicitMaxWidth });
		return { ...g, preset, showHeading: groups.length > 1 || g.isPast || g.isCustom, rows: Math.ceil(g.items.length / preset.cols) };
	});
	let contentW = 0;
	for (const g of planned) {
		contentW = Math.max(contentW, Math.min(g.items.length, g.preset.cols) * g.preset.cell_w);
		if (g.showHeading) {
			contentW = Math.max(contentW, Math.min(canvasCap - 32, Math.round(estimatePixelWidth(g.title, 12, true) + 30)));
		}
	}
	const rawWidth = Math.max(contentW + 32, Math.min(400, canvasCap));
	const totalRows = planned.reduce((acc, g) => acc + g.rows, 0);
	return {
		planned,
		width: hasExplicitMaxWidth ? Math.min(rawWidth, explicitCap) : rawWidth,
		rowStep: totalRows > 1 ? Math.min(45, Math.floor(250 / (totalRows - 1))) : 0,
	};
}

export function renderSponsorsSvg(
	sponsors,
	{ featuredThreshold = FEATURED_THRESHOLD, tiers = null, mode = "auto", tierLabelAlign = "center", maxWidth = null } = {},
) {
	const groups = resolveTierGroups(sponsors, { featuredThreshold, tiers });
	if (!groups.length) return renderEmptySvg();
	const { planned, width, rowStep } = planWallLayout(groups, { maxWidth });

	const defs = [];
	const body = [];
	let y = 10;
	let rowOffset = 0;
	for (let i = 0; i < planned.length; i++) {
		const g = planned[i];
		const [gDefs, gBody, nextY] = renderTierSection(g.items, {
			startY: y, width, avatarSize: g.preset.avatar_size, cellW: g.preset.cell_w, cellH: g.preset.cell_h,
			cols: g.preset.cols, featured: g.preset.featured, heading: g.showHeading ? g.title : null,
			clipPrefix: g.clipPrefix, maxChars: g.preset.max_chars, showLabels: g.preset.show_labels,
			tierLabelAlign, rowOffset, rowStep,
		});
		defs.push(...gDefs);
		body.push(...gBody);
		y = nextY + (i + 1 < planned.length ? 12 : 0);
		rowOffset += g.rows;
	}
	const height = y + 6;
	return [
		`<svg xmlns="http://www.w3.org/2000/svg" class="font" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Sponsors">`,
		renderWallStyle(mode),
		...(defs.length ? ["  <defs>", ...defs, "  </defs>"] : []),
		'  <g class="tile">',
		...body,
		"  </g>",
		"</svg>",
		"",
	].join("\n");
}
