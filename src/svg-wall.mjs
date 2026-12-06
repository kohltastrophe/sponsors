import {
	DEFAULT_THEME,
	FEATURED_THRESHOLD,
	normalizeTheme,
	normalizeTierLabelAlign,
	PLATFORMS,
	SVG_THEMES,
	TIER_PRESETS,
} from "./config.mjs";
import {
	buildM3EShape,
	escapeXml,
	estimatePixelWidth,
	firstInitial,
	sanitizeHttpUrl,
	truncateLabel,
	truncateToPixelWidth,
	validateDataUri,
} from "./svg-shapes.mjs";
import { renderWallStyle } from "./svg-styles.mjs";

const FEATURED_AVATAR_SHAPES = Object.freeze([
	"cookie9",
	"flower",
	"softBurst",
	"clover4",
]);

const SMALL_LIST_MAX_SPONSORS = 20;
const HIGH_VOLUME_TIER_THRESHOLD = 12;
const SMALL_CANVAS_CAP = 520;
const LARGE_CANVAS_CAP = 560;

// Mobile-legible expressive defaults (<= 20 total sponsors -> ~480–520px canvas)
const EXPRESSIVE_SMALL_PRESETS = Object.freeze({
	xl: Object.freeze({
		avatar_size: 76,
		cell_w: 112,
		cell_h: 106,
		cols: 4,
		featured: true,
		max_chars: 16,
		show_labels: true,
	}),
	lg: Object.freeze({
		avatar_size: 64,
		cell_w: 96,
		cell_h: 92,
		cols: 5,
		featured: true,
		max_chars: 14,
		show_labels: true,
	}),
	md: Object.freeze({
		avatar_size: 54,
		cell_w: 82,
		cell_h: 82,
		cols: 6,
		featured: true,
		max_chars: 12,
		show_labels: true,
	}),
	base: Object.freeze({
		avatar_size: 46,
		cell_w: 78,
		cell_h: 74,
		cols: 6,
		featured: false,
		max_chars: 11,
		show_labels: true,
	}),
	sm: Object.freeze({
		avatar_size: 42,
		cell_w: 70,
		cell_h: 70,
		cols: 7,
		featured: false,
		max_chars: 10,
		show_labels: true,
	}),
	xs: Object.freeze({
		avatar_size: 36,
		cell_w: 50,
		cell_h: 50,
		cols: 9,
		featured: false,
		max_chars: 10,
		show_labels: false,
	}),
});

// Compact adaptive grids for > 20 sponsors (<= 560px canvas for crisp ~0.64x mobile rendering; featured stays labeled)
const EXPRESSIVE_LARGE_PRESETS = Object.freeze({
	xl: Object.freeze({
		avatar_size: 76,
		cell_w: 112,
		cell_h: 106,
		cols: 4,
		featured: true,
		max_chars: 14,
		show_labels: true,
	}),
	lg: Object.freeze({
		avatar_size: 64,
		cell_w: 96,
		cell_h: 92,
		cols: 5,
		featured: true,
		max_chars: 13,
		show_labels: true,
	}),
	md: Object.freeze({
		avatar_size: 54,
		cell_w: 84,
		cell_h: 82,
		cols: 6,
		featured: true,
		max_chars: 11,
		show_labels: true,
	}),
	base: Object.freeze({
		avatar_size: 46,
		cell_w: 58,
		cell_h: 58,
		cols: 9,
		featured: false,
		max_chars: 11,
		show_labels: false,
	}),
	sm: Object.freeze({
		avatar_size: 42,
		cell_w: 54,
		cell_h: 54,
		cols: 9,
		featured: false,
		max_chars: 10,
		show_labels: false,
	}),
	xs: Object.freeze({
		avatar_size: 36,
		cell_w: 48,
		cell_h: 48,
		cols: 10,
		featured: false,
		max_chars: 10,
		show_labels: false,
	}),
});

function isRenderableSponsor(sponsor) {
	if (!sponsor || typeof sponsor !== "object") return false;
	return Boolean(
		String(sponsor.login || "").trim() || String(sponsor.name || "").trim(),
	);
}

export function sortSponsors(sponsors) {
	return [...(sponsors || [])].sort((a, b) => {
		const aPast = a.is_past ? 1 : 0;
		const bPast = b.is_past ? 1 : 0;
		if (aPast !== bPast) return aPast - bPast;

		const aOneTime = a.is_one_time ? 1 : 0;
		const bOneTime = b.is_one_time ? 1 : 0;
		if (aOneTime !== bOneTime) return aOneTime - bOneTime;

		if (b.monthly_dollars !== a.monthly_dollars) {
			return b.monthly_dollars - a.monthly_dollars;
		}
		const loginCmp = String(a.login || "")
			.toLowerCase()
			.localeCompare(String(b.login || "").toLowerCase());
		if (loginCmp !== 0) return loginCmp;
		return String(a.name || "")
			.toLowerCase()
			.localeCompare(String(b.name || "").toLowerCase());
	});
}

export function renderEmptySvg() {
	return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" width="1" height="1" role="img" aria-label="Sponsors"></svg>\n';
}

function doesSponsorMatchTier(sponsor, tier) {
	if (tier.monthlyDollars < 0) return sponsor.is_past;
	if (sponsor.is_past) return false;
	if (tier.isOneTime === true) {
		return sponsor.is_one_time && sponsor.monthly_dollars >= tier.monthlyDollars;
	}
	if (tier.isOneTime === false) {
		return (
			!sponsor.is_one_time && sponsor.monthly_dollars >= tier.monthlyDollars
		);
	}
	if (tier.monthlyDollars > 0 && sponsor.is_one_time) return false;
	return sponsor.monthly_dollars >= tier.monthlyDollars;
}

function positiveFinite(val) {
	if (val == null) return null;
	const n = Number(val);
	return Number.isFinite(n) && n > 0 ? n : null;
}

function positiveInt(val) {
	if (val == null) return null;
	const n = Math.trunc(Number(val));
	return Number.isFinite(n) && n >= 1 ? n : null;
}

function normalizeTierPresetOverrides(rawTier, presetName) {
	const basePreset = TIER_PRESETS[presetName] || TIER_PRESETS.base;
	const customAvatarSize = positiveFinite(rawTier.avatar_size);
	const showLabels =
		rawTier.show_labels != null ? Boolean(rawTier.show_labels) : null;
	const cols = positiveInt(rawTier.cols);
	const cellW = positiveFinite(rawTier.cell_w);
	const cellH = positiveFinite(rawTier.cell_h);
	const maxChars = positiveInt(rawTier.max_chars);
	return {
		...basePreset,
		preset_name: presetName,
		...(customAvatarSize ? { avatar_size: customAvatarSize } : {}),
		...(rawTier.featured != null ? { featured: Boolean(rawTier.featured) } : {}),
		...(showLabels != null ? { show_labels: showLabels } : {}),
		...(cols != null ? { cols } : {}),
		...(cellW != null ? { cell_w: cellW } : {}),
		...(cellH != null ? { cell_h: cellH } : {}),
		...(maxChars != null ? { max_chars: maxChars } : {}),
		_overrides: {
			avatar_size: customAvatarSize,
			show_labels: showLabels,
			cols,
			cell_w: cellW,
			cell_h: cellH,
			max_chars: maxChars,
			featured: rawTier.featured != null ? Boolean(rawTier.featured) : null,
		},
	};
}

function resolveDefaultGroups(validSponsors, featuredThreshold) {
	const featured = validSponsors.filter(
		(s) =>
			!s.is_past && !s.is_one_time && s.monthly_dollars >= featuredThreshold,
	);
	const standard = validSponsors.filter(
		(s) =>
			!s.is_past && (s.is_one_time || s.monthly_dollars < featuredThreshold),
	);
	const past = validSponsors.filter((s) => s.is_past);
	const groups = [];
	if (featured.length > 0) {
		groups.push({
			title: "Featured sponsors",
			items: featured,
			preset: { ...TIER_PRESETS.lg, preset_name: "lg" },
			clipPrefix: "feat",
			isPast: false,
			isCustom: false,
		});
	}
	if (standard.length > 0) {
		groups.push({
			title: "Sponsors",
			items: standard,
			preset: { ...TIER_PRESETS.base, preset_name: "base" },
			clipPrefix: "std",
			isPast: false,
			isCustom: false,
		});
	}
	if (past.length > 0) {
		groups.push({
			title: "Past sponsors",
			items: past,
			preset: { ...TIER_PRESETS.xs, preset_name: "xs" },
			clipPrefix: "past",
			isPast: true,
			isCustom: false,
		});
	}
	return groups;
}

export function resolveTierGroups(
	sponsors,
	{ featuredThreshold = FEATURED_THRESHOLD, tiers = null } = {},
) {
	const validSponsors = (sponsors || []).filter((s) => isRenderableSponsor(s));
	if (!Array.isArray(tiers) || tiers.length === 0) {
		return resolveDefaultGroups(validSponsors, featuredThreshold);
	}

	const remaining = [...validSponsors];
	const sortedTiers = [...tiers]
		.map((t, idx) => {
			const presetName =
				typeof t.preset === "string" && TIER_PRESETS[t.preset]
					? t.preset
					: "base";
			const monthlyDollars = t.monthlyDollars ?? t.monthly_dollars ?? 0;
			return {
				title: t.title || `Tier ${idx + 1}`,
				monthlyDollars,
				isOneTime: t.isOneTime ?? t.is_one_time ?? null,
				preset: normalizeTierPresetOverrides(t, presetName),
				clipPrefix: `tier${idx}`,
				isPast: monthlyDollars < 0,
				isCustom: Boolean(t.title),
			};
		})
		.sort((a, b) => b.monthlyDollars - a.monthlyDollars);

	const groups = [];
	for (const tier of sortedTiers) {
		const matched = [];
		for (let i = remaining.length - 1; i >= 0; i--) {
			if (doesSponsorMatchTier(remaining[i], tier)) {
				matched.unshift(remaining[i]);
				remaining.splice(i, 1);
			}
		}
		if (matched.length > 0) {
			groups.push({
				title: tier.title,
				items: sortSponsors(matched),
				preset: tier.preset,
				clipPrefix: tier.clipPrefix,
				isPast: tier.isPast,
				isCustom: tier.isCustom,
			});
		}
	}
	return groups;
}

function resolveCellMetrics(base, ov, avatarSize, showLabels) {
	if (ov.avatar_size == null && ov.show_labels == null) {
		return {
			cellW: ov.cell_w ?? base.cell_w,
			cellH: ov.cell_h ?? base.cell_h,
			maxChars: ov.max_chars ?? base.max_chars,
		};
	}
	if (!showLabels) {
		const pad = Math.max(10, Math.round(avatarSize * 0.24));
		return {
			cellW: ov.cell_w ?? avatarSize + pad,
			cellH: ov.cell_h ?? avatarSize + pad,
			maxChars: ov.max_chars ?? base.max_chars,
		};
	}
	const horizPad = Math.max(24, Math.round(avatarSize * 0.35));
	const cellW = ov.cell_w ?? Math.max(base.cell_w, avatarSize + horizPad);
	return {
		cellW,
		cellH: ov.cell_h ?? Math.max(base.cell_h, avatarSize + 30),
		maxChars: ov.max_chars ?? Math.max(8, Math.floor((cellW - 10) / 6.5)),
	};
}

function resolveAdaptivePreset(
	group,
	{ expressive, largeList, canvasCap, hasExplicitMaxWidth },
) {
	const name = group.preset.preset_name || "base";
	const ov = group.preset._overrides || {};
	const presetTable = !expressive
		? TIER_PRESETS
		: largeList
			? EXPRESSIVE_LARGE_PRESETS
			: EXPRESSIVE_SMALL_PRESETS;
	const base = presetTable[name] || presetTable.base;

	const featured = ov.featured ?? base.featured;
	const defaultShowLabels =
		!expressive || (base.show_labels !== false && !(largeList && !featured));
	const showLabels = ov.show_labels ?? defaultShowLabels;
	const avatarSize = ov.avatar_size ?? base.avatar_size;
	const { cellW, cellH, maxChars } = resolveCellMetrics(
		base,
		ov,
		avatarSize,
		showLabels,
	);

	const maxColsForWidth = Math.max(1, Math.floor((canvasCap - 32) / cellW));
	const autoFillCols =
		!showLabels &&
		ov.cols == null &&
		(hasExplicitMaxWidth || ov.avatar_size != null);
	const baseCols = autoFillCols
		? maxColsForWidth
		: Math.min(base.cols, maxColsForWidth);
	const requestedCols = Math.max(1, ov.cols ?? baseCols);
	const cols = hasExplicitMaxWidth
		? Math.max(1, Math.min(requestedCols, maxColsForWidth))
		: requestedCols;

	return {
		avatar_size: avatarSize,
		cell_w: cellW,
		cell_h: cellH,
		cols,
		featured,
		max_chars: maxChars,
		show_labels: showLabels,
	};
}

function buildAvatarShapeDef(shapeKey, { clipPrefix, avatarSize, expressive, featured }) {
	const r = avatarSize / 2;
	const shapeId = `${clipPrefix}-${shapeKey}`;
	const clipId = `clip-${clipPrefix}-${shapeKey}`;
	let geomEl;
	let clipGeomEl;
	if (expressive && featured) {
		geomEl = `<path d="${buildM3EShape(shapeKey, 0, 0, r)}" />`;
		// Circular inner clip keeps featured photos upright while the outer M3E scalloped seal rotates slowly behind it
		clipGeomEl = `<circle cx="0" cy="0" r="${Math.max(8, r - 3).toFixed(1)}" />`;
	} else if (expressive) {
		const rx = avatarSize >= 46 ? 16 : 12;
		geomEl = `<rect x="${(-r).toFixed(1)}" y="${(-r).toFixed(1)}" width="${avatarSize}" height="${avatarSize}" rx="${rx}" />`;
		clipGeomEl = geomEl;
	} else {
		geomEl = `<circle cx="0" cy="0" r="${r.toFixed(1)}" />`;
		clipGeomEl = geomEl;
	}
	const defEl = geomEl.replace(/^<(\w+)/, `<$1 id="${shapeId}"`);
	const clipEl = `<clipPath id="${clipId}">${clipGeomEl}</clipPath>`;
	return { shapeId, clipId, defEl, clipEl };
}

function renderTierHeading(heading, { y, width, expressive, tierLabelAlign }) {
	const padX = 16;
	const maxPillW = Math.max(68, width - padX * 2);
	const fontPx = 12;
	const safeHeading = truncateToPixelWidth(
		heading,
		expressive ? maxPillW - 30 : maxPillW,
		fontPx,
		true,
	);
	const alignedLeft = tierLabelAlign === "left";

	if (!expressive) {
		const textX = alignedLeft ? padX : width / 2;
		const anchor = alignedLeft ? "start" : "middle";
		return {
			lines: [
				`  <text class="font tier-heading" x="${textX.toFixed(1)}" y="${y + 14}" text-anchor="${anchor}">${escapeXml(safeHeading)}</text>`,
			],
			nextY: y + 28,
		};
	}

	const pillW = Math.min(
		maxPillW,
		Math.max(68, Math.round(estimatePixelWidth(safeHeading, 12, true) + 30)),
	);
	const pillX = alignedLeft ? padX : (width - pillW) / 2;
	const textX = pillX + pillW / 2;
	return {
		lines: [
			`  <rect class="tier-pill" x="${pillX.toFixed(1)}" y="${y}" width="${pillW}" height="28" rx="14" />`,
			`  <text class="font tier-heading" x="${textX.toFixed(1)}" y="${y + 18}" text-anchor="middle">${escapeXml(safeHeading)}</text>`,
		],
		nextY: y + 44,
	};
}

function fmtCoord(n) {
	const rounded = Math.round(n * 10) / 10;
	return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function renderAvatarGraphic({
	sponsor,
	validUri,
	shapeId,
	clipId,
	avatarSize,
	featured,
	expressive,
	ringClass,
	spinClass,
}) {
	const r = avatarSize / 2;
	const negR = fmtCoord(-r);
	if (validUri) {
		if (expressive && featured) {
			return `<use href="#${shapeId}" class="${ringClass} ${spinClass}"/><image x="${negR}" y="${negR}" width="${avatarSize}" height="${avatarSize}" href="${validUri}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clipId})"/>`;
		}
		return `<image x="${negR}" y="${negR}" width="${avatarSize}" height="${avatarSize}" href="${validUri}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clipId})"/><use href="#${shapeId}" class="${ringClass}"/>`;
	}
	const initial = escapeXml(firstInitial(sponsor.name || sponsor.login));
	const fontPx = Math.trunc(avatarSize * 0.4);
	const fallbackClass = featured ? "avatar-fallback-featured" : "avatar-fallback";
	const initialClass = featured ? "avatar-initial-featured" : "avatar-initial";
	const badgeClass =
		expressive && featured
			? `${ringClass} ${spinClass}`
			: `${ringClass} ${fallbackClass}`;
	return `<use href="#${shapeId}" class="${badgeClass}"/><text class="${initialClass}" y="${fmtCoord(fontPx * 0.35)}">${initial}</text>`;
}

function renderSponsorCell({
	sponsor,
	cx,
	cy,
	avatarSize,
	featured,
	expressive,
	showLabels,
	labelMax,
	shapeId,
	clipId,
	validUri,
	spinClass,
}) {
	const escLogin = escapeXml(sponsor.login);
	const escName = escapeXml(sponsor.name || sponsor.login);
	const escUrl = escapeXml(sanitizeHttpUrl(sponsor.url));
	const tooltip =
		sponsor.platform === PLATFORMS.KOFI &&
		sponsor.login.toLowerCase() === sponsor.name.toLowerCase()
			? `${escName} (Ko-fi)`
			: escLogin
				? `${escName} (@${escLogin})`
				: escName;
	const ringClass = featured ? "avatar-ring-featured" : "avatar-ring";
	const graphic = renderAvatarGraphic({
		sponsor,
		validUri,
		shapeId,
		clipId,
		avatarSize,
		featured,
		expressive,
		ringClass,
		spinClass,
	});
	const r = avatarSize / 2;
	let labelSvg = "";
	if (showLabels) {
		const rawLabel = featured
			? sponsor.name || sponsor.login
			: sponsor.login || sponsor.name;
		const labelText = truncateLabel(rawLabel, labelMax);
		const labelClass = featured ? "sponsor-name" : "sponsor-login";
		const labelOffset = expressive && featured ? 17 : 16;
		labelSvg = `<text class="${labelClass}" y="${fmtCoord(r + labelOffset)}">${escapeXml(labelText)}</text>`;
	}

	const translate = `transform="translate(${fmtCoord(cx)},${fmtCoord(cy)})"`;
	const openTag = escUrl
		? `<a href="${escUrl}" target="_blank" ${translate}>`
		: `<g ${translate}>`;
	const closeTag = escUrl ? "</a>" : "</g>";
	const inner = expressive
		? `<g class="avatar-in">${graphic}${labelSvg}</g>`
		: `${graphic}${labelSvg}`;
	return `${openTag}<title>${tooltip}</title>${inner}${closeTag}`;
}

function resolveSponsorShapeDef(
	idx,
	{ expressive, featured, clipPrefix, avatarSize, shapeMap },
) {
	let shapeKey = "circle";
	if (expressive && featured) {
		shapeKey = FEATURED_AVATAR_SHAPES[idx % FEATURED_AVATAR_SHAPES.length];
	} else if (expressive) {
		shapeKey = "rect";
	}
	let shapeDef = shapeMap.get(shapeKey);
	if (!shapeDef) {
		shapeDef = buildAvatarShapeDef(shapeKey, {
			clipPrefix,
			avatarSize,
			expressive,
			featured,
		});
		shapeMap.set(shapeKey, shapeDef);
	}
	return { shapeKey, shapeDef };
}

function renderTierRow(rowItems, rowIdx, ctx) {
	const lines = [];
	const rowStartX = (ctx.width - rowItems.length * ctx.cellW) / 2;
	const rowDelayMs = Math.min(
		250,
		(ctx.rowOffset + rowIdx) * ctx.effectiveRowStep,
	);
	const wrapDelay = ctx.expressive && rowDelayMs > 0;
	if (wrapDelay) {
		lines.push(`  <g style="--d:${rowDelayMs}ms">`);
	}
	for (let colIdx = 0; colIdx < rowItems.length; colIdx++) {
		const sponsor = rowItems[colIdx];
		const idx = rowIdx * ctx.safeCols + colIdx;
		const { shapeKey, shapeDef } = resolveSponsorShapeDef(idx, ctx);
		const validUri = validateDataUri(sponsor.avatar_data_uri);
		if (validUri) {
			ctx.clipSet.add(shapeKey);
		}
		lines.push(
			renderSponsorCell({
				sponsor,
				cx: rowStartX + colIdx * ctx.cellW + ctx.cellW / 2,
				cy: ctx.y + ctx.r,
				avatarSize: ctx.avatarSize,
				featured: ctx.featured,
				expressive: ctx.expressive,
				showLabels: ctx.showLabels,
				labelMax: ctx.labelMax,
				shapeId: shapeDef.shapeId,
				clipId: shapeDef.clipId,
				validUri,
				spinClass: idx % 2 === 0 ? "f-cw" : "f-ccw",
			}),
		);
	}
	if (wrapDelay) {
		lines.push("  </g>");
	}
	return lines;
}

export function renderTierSection(
	sponsors,
	{
		startY,
		width,
		avatarSize,
		cellW,
		cellH,
		cols,
		featured,
		heading,
		clipPrefix,
		maxChars = null,
		showLabels = true,
		theme = DEFAULT_THEME,
		tierLabelAlign = "center",
		rowOffset = 0,
		rowStep = null,
	},
) {
	const validSponsors = (sponsors || []).filter((s) => isRenderableSponsor(s));
	const safeCols = Math.max(1, Math.trunc(Number(cols) || 1));
	const expressive = normalizeTheme(theme) === SVG_THEMES.EXPRESSIVE;
	const defs = [];
	const body = [];
	let y = startY;

	if (heading) {
		const h = renderTierHeading(heading, {
			y,
			width,
			expressive,
			tierLabelAlign: normalizeTierLabelAlign(tierLabelAlign),
		});
		body.push(...h.lines);
		y = h.nextY;
	}

	const rows = Math.ceil(validSponsors.length / safeCols);
	const effectiveRowStep =
		rowStep ?? (rows > 1 ? Math.min(45, Math.floor(250 / (rows - 1))) : 0);
	const shapeMap = new Map();
	const clipSet = new Set();
	body.push(`  <g font-size="${Math.trunc(avatarSize * 0.4)}">`);

	const rowCtx = {
		width,
		avatarSize,
		r: avatarSize / 2,
		cellW,
		safeCols,
		featured,
		expressive,
		showLabels,
		labelMax: maxChars ?? (featured ? 14 : 12),
		clipPrefix,
		rowOffset,
		effectiveRowStep,
		shapeMap,
		clipSet,
		y,
	};
	for (let rowIdx = 0; rowIdx < rows; rowIdx++) {
		rowCtx.y = y;
		const rowItems = validSponsors.slice(
			rowIdx * safeCols,
			(rowIdx + 1) * safeCols,
		);
		body.push(...renderTierRow(rowItems, rowIdx, rowCtx));
		y += cellH;
	}
	body.push("  </g>");

	for (const [key, def] of shapeMap.entries()) {
		defs.push(`    ${def.defEl}`);
		if (clipSet.has(key)) {
			defs.push(`    ${def.clipEl}`);
		}
	}

	return [defs, body, y];
}

function measureWallContentWidth(planned, { expressive, canvasCap }) {
	let contentW = 0;
	for (const g of planned) {
		const gridW = Math.min(g.items.length, g.preset.cols) * g.preset.cell_w;
		if (gridW > contentW) contentW = gridW;
		if (g.showHeading && expressive) {
			const pillW = Math.min(
				canvasCap - 32,
				Math.round(estimatePixelWidth(g.title, 12, true) + 30),
			);
			if (pillW > contentW) contentW = pillW;
		}
	}
	return contentW;
}

function planWallLayout(groups, { expressive, maxWidth }) {
	const totalSponsors = groups.reduce((acc, g) => acc + g.items.length, 0);
	const hasHighVolumeLowerTier = groups.some(
		(g) => !g.preset.featured && g.items.length > HIGH_VOLUME_TIER_THRESHOLD,
	);
	const largeList =
		expressive &&
		(totalSponsors > SMALL_LIST_MAX_SPONSORS || hasHighVolumeLowerTier);
	const defaultCap = !expressive
		? 720
		: largeList
			? LARGE_CANVAS_CAP
			: SMALL_CANVAS_CAP;
	const explicitCap = Number(maxWidth);
	const hasExplicitMaxWidth = maxWidth != null && explicitCap >= 240;
	const canvasCap = hasExplicitMaxWidth ? explicitCap : defaultCap;

	const planned = groups.map((g) => {
		const preset = resolveAdaptivePreset(g, {
			expressive,
			largeList,
			canvasCap,
			hasExplicitMaxWidth,
		});
		const showHeading = groups.length > 1 || g.isPast || g.isCustom;
		const rows = Math.ceil(g.items.length / preset.cols);
		return { ...g, preset, showHeading, rows };
	});

	const contentW = measureWallContentWidth(planned, { expressive, canvasCap });
	const minW = expressive ? Math.min(400, canvasCap) : 680;
	const rawWidth = Math.max(contentW + (expressive ? 32 : 8), minW);
	const width = hasExplicitMaxWidth ? Math.min(rawWidth, explicitCap) : rawWidth;
	const totalRows = planned.reduce((acc, g) => acc + g.rows, 0);
	const rowStep =
		totalRows > 1 ? Math.min(45, Math.floor(250 / (totalRows - 1))) : 0;

	return { planned, width, rowStep };
}

export function renderSponsorsSvg(
	sponsors,
	{
		featuredThreshold = FEATURED_THRESHOLD,
		tiers = null,
		theme = DEFAULT_THEME,
		mode = "auto",
		tierLabelAlign = "center",
		maxWidth = null,
	} = {},
) {
	const groups = resolveTierGroups(sponsors, { featuredThreshold, tiers });
	if (groups.length === 0) {
		return renderEmptySvg();
	}

	const resolvedTheme = normalizeTheme(theme);
	const expressive = resolvedTheme === SVG_THEMES.EXPRESSIVE;
	const { planned, width, rowStep } = planWallLayout(groups, {
		expressive,
		maxWidth,
	});

	const defs = [];
	const body = [];
	let y = expressive ? 10 : 18;
	let rowOffset = 0;

	for (let i = 0; i < planned.length; i++) {
		const g = planned[i];
		const [gDefs, gBody, nextY] = renderTierSection(g.items, {
			startY: y,
			width,
			avatarSize: g.preset.avatar_size,
			cellW: g.preset.cell_w,
			cellH: g.preset.cell_h,
			cols: g.preset.cols,
			featured: g.preset.featured,
			heading: g.showHeading ? g.title : null,
			clipPrefix: g.clipPrefix,
			maxChars: g.preset.max_chars,
			showLabels: g.preset.show_labels,
			theme: resolvedTheme,
			tierLabelAlign,
			rowOffset,
			rowStep,
		});
		defs.push(...gDefs);
		body.push(...gBody);
		y = nextY;
		rowOffset += g.rows;
		if (i + 1 < planned.length) {
			y += expressive ? 12 : 10;
		}
	}

	const height = expressive ? y + 6 : y + 4;
	const lines = [
		`<svg xmlns="http://www.w3.org/2000/svg" class="font" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Sponsors">`,
		renderWallStyle(resolvedTheme, mode),
	];
	if (defs.length > 0) {
		lines.push("  <defs>", ...defs, "  </defs>");
	}
	if (expressive) {
		lines.push('  <g class="tile">', ...body, "  </g>");
	} else {
		lines.push(...body);
	}
	lines.push("</svg>", "");
	return lines.join("\n");
}
