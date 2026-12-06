import { DEFAULT_THEME, normalizePlatform, normalizeTheme, SVG_THEMES } from "./config.mjs";
import {
	buildAsymmetricRectPath,
	buildM3EShape,
	escapeXml,
	estimatePixelWidth,
	truncateToPixelWidth,
} from "./svg-shapes.mjs";
import { renderCardStyle } from "./svg-styles.mjs";

const GITHUB_HEART_PATH =
	"M7.655 14.916v-.001h-.002l-.006-.003-.018-.01a22.066 22.066 0 0 1-3.744-2.584" +
	"C2.045 10.731 0 8.35 0 5.5 0 2.836 2.086 1 4.25 1 5.797 1 7.153 1.802 8 3.02" +
	" 8.847 1.802 10.203 1 11.75 1 13.914 1 16 2.836 16 5.5c0 2.85-2.044 5.231-3.886 6.818" +
	"a22.094 22.094 0 0 1-3.433 2.414 7.152 7.152 0 0 1-.31.17l-.018.01-.008.004a.75.75 0 0 1-.69 0Z";

const KOFI_CUP_PATH =
	"M1 3.5A1 1 0 0 1 2 2.5h9.5a1 1 0 0 1 1 1V4.5h1.25a2.75 2.75 0 0 1 0 5.5H12.4" +
	"A4.5 4.5 0 0 1 8 13.75H5.5A4.5 4.5 0 0 1 1 9.25V3.5Z" +
	"M12.5 6v2.5h1.25a1.25 1.25 0 0 0 0-2.5H12.5Z" +
	"M6.75 10.9c.38-.24 2.85-1.85 2.85-3.7 0-1.05-.8-1.82-1.75-1.82-.48 0-.86.24-1.1.6" +
	"-.24-.36-.62-.6-1.1-.6-.95 0-1.75.77-1.75 1.82 0 1.85 2.47 3.46 2.85 3.7Z";

const OPENCOLLECTIVE_RING_MAIN =
	"M 4.63 -5.52 A 7.2 7.2 0 1 0 4.63 5.52 L 2.89 3.45 A 4.5 4.5 0 1 1 2.89 -3.45 Z";
const OPENCOLLECTIVE_RING_ARC =
	"M 6.11 -3.82 A 7.2 7.2 0 0 1 6.11 3.82 L 3.82 2.38 A 4.5 4.5 0 0 0 3.82 -2.38 Z";

const POLAR_STAR_PATH =
	"M 0 -7.5 C 1.2 -2.4 2.4 -1.2 7.5 0 C 2.4 1.2 1.2 2.4 0 7.5 C -1.2 2.4 -2.4 1.2 -7.5 0 C -2.4 -1.2 -1.2 -2.4 0 -7.5 Z";

const PATREON_MARK_PATH =
	"M -6.5 -6.5 h 2.6 v 13 h -2.6 Z M 2 -6.5 a 4.5 4.5 0 1 0 0 9 a 4.5 4.5 0 1 0 0 -9 Z";

const EXPRESSIVE_CARD_WIDTH = 422;

const PLATFORM_CARD_SPECS = Object.freeze({
	github: Object.freeze({
		ariaLabel: "Sponsor on GitHub Sponsors",
		activeTitle: "GitHub Sponsors",
		emptyTitle: "Be the first sponsor",
		activeSubtitle: "Monthly & one-time tiers",
		emptySubtitle: "Get featured across every repo",
		pillLabel: "Sponsor",
		watermarkKind: "softBurst",
		medallionKind: "cookie9",
		wmAnimClass: "wm-spin-cw",
		frameAnimClass: "frame-spin-ccw",
		iconAnimClass: "icon-pulse-github",
		defaultDelayMs: 0,
		iconCentered: `<path class="cta-icon-github" transform="translate(-6.8, -6.5) scale(0.85)" d="${GITHUB_HEART_PATH}" />`,
	}),
	kofi: Object.freeze({
		ariaLabel: "Support on Ko-fi",
		activeTitle: "Ko-fi",
		emptyTitle: "Be the first on Ko-fi",
		activeSubtitle: "0% fee tips & memberships",
		emptySubtitle: "0% fee · tag @github for avatar",
		pillLabel: "Support",
		watermarkKind: "clover4",
		medallionKind: "flower",
		wmAnimClass: "wm-spin-ccw",
		frameAnimClass: "frame-spin-cw",
		iconAnimClass: "icon-float-kofi",
		defaultDelayMs: 80,
		iconCentered: `<path class="cta-icon-kofi" fill-rule="evenodd" transform="translate(-6.75, -8.125)" d="${KOFI_CUP_PATH}" />`,
	}),
	opencollective: Object.freeze({
		ariaLabel: "Back on OpenCollective",
		activeTitle: "OpenCollective",
		emptyTitle: "Back OpenCollective",
		activeSubtitle: "Transparent OSS funding",
		emptySubtitle: "Transparent OSS funding",
		pillLabel: "Contribute",
		watermarkKind: "sunny",
		medallionKind: "puffyDiamond",
		wmAnimClass: "wm-spin-cw",
		frameAnimClass: "frame-spin-ccw",
		iconAnimClass: "icon-breathe",
		defaultDelayMs: 140,
		iconCentered: `<path class="cta-icon-opencollective" d="${OPENCOLLECTIVE_RING_MAIN}" /><path class="cta-icon-opencollective" fill-opacity="0.55" d="${OPENCOLLECTIVE_RING_ARC}" />`,
	}),
	polar: Object.freeze({
		ariaLabel: "Subscribe on Polar",
		activeTitle: "Polar",
		emptyTitle: "Polar",
		activeSubtitle: "Open-source funding & tiers",
		emptySubtitle: "Open-source funding & tiers",
		pillLabel: "Sponsor",
		watermarkKind: "softBurst",
		medallionKind: "gem",
		wmAnimClass: "wm-spin-ccw",
		frameAnimClass: "frame-spin-cw",
		iconAnimClass: "icon-breathe",
		defaultDelayMs: 200,
		iconCentered: `<path class="cta-icon-polar" d="${POLAR_STAR_PATH}" />`,
	}),
	patreon: Object.freeze({
		ariaLabel: "Support on Patreon",
		activeTitle: "Patreon",
		emptyTitle: "Patreon",
		activeSubtitle: "Monthly memberships",
		emptySubtitle: "Monthly memberships",
		pillLabel: "Become a patron",
		watermarkKind: "clover4",
		medallionKind: "arch",
		wmAnimClass: "wm-spin-cw",
		frameAnimClass: "frame-breathe",
		iconAnimClass: "icon-breathe",
		defaultDelayMs: 260,
		iconCentered: `<path class="cta-icon-patreon" fill-rule="evenodd" d="${PATREON_MARK_PATH}" />`,
	}),
});

function resolvePlatformCardCopy(normPlatform, hasMonthlySponsors) {
	const spec = PLATFORM_CARD_SPECS[normPlatform];
	if (!spec) {
		throw new Error(`Unsupported platform '${normPlatform}'`);
	}
	return {
		ariaLabel: spec.ariaLabel,
		title: hasMonthlySponsors ? spec.activeTitle : spec.emptyTitle,
		subtitle: hasMonthlySponsors ? spec.activeSubtitle : spec.emptySubtitle,
		pillLabel: spec.pillLabel,
		watermarkKind: spec.watermarkKind,
		medallionKind: spec.medallionKind,
		wmAnimClass: spec.wmAnimClass,
		frameAnimClass: spec.frameAnimClass,
		iconAnimClass: spec.iconAnimClass,
		defaultDelayMs: spec.defaultDelayMs,
		iconCentered: spec.iconCentered,
	};
}

function resolvePillWidth(pillLabel, expressive, hasMonthlySponsors) {
	const padX = expressive ? 32 : 22;
	const minW = expressive ? 80 : hasMonthlySponsors ? 70 : 72;
	return Math.max(minW, Math.round(estimatePixelWidth(pillLabel, 12, true) + padX));
}

function renderExpressiveCard({
	normPlatform,
	copy,
	styleBlock,
	hasMonthlySponsors,
	width = EXPRESSIVE_CARD_WIDTH,
	delayMs = copy.defaultDelayMs,
}) {
	const slotW = Math.max(280, Math.round(Number(width) || EXPRESSIVE_CARD_WIDTH));
	const height = 96;
	const bodyX = 4;
	const bodyY = 4;
	const bodyW = slotW - bodyX * 2;
	const bodyH = 88;
	const padX = 16;
	const cx = bodyX + padX + 22;
	const cy = bodyY + bodyH / 2;

	const pillW = resolvePillWidth(copy.pillLabel, true, hasMonthlySponsors);
	const pillH = 32;
	const pillRx = 16;
	const pillX = bodyX + bodyW - pillW - padX;
	const pillY = bodyY + (bodyH - pillH) / 2;
	const pillCenterX = (pillX + pillW / 2).toFixed(1);
	const pillTextY = (bodyY + 48.2).toFixed(1);

	const textX = bodyX + padX + 44 + 12;
	const titleY = bodyY + 39;
	const subY = bodyY + 59;
	const availW = Math.max(60, pillX - textX - 12);
	const safeTitle = truncateToPixelWidth(copy.title, availW, 16, true);
	const safeSub = truncateToPixelWidth(copy.subtitle, availW, 12, false);

	// Exact 414x88 body (4px margin on all 4 sides in 422x96 -> 4dp/8dp M3E 1.5.0 bento rhythm matching GitHub's 846px .Box-body)
	const cardPath = buildAsymmetricRectPath(bodyX, bodyY, bodyW, bodyH, {
		tl: 20,
		tr: 20,
		br: 20,
		bl: 20,
	});
	const wmX = bodyX + bodyW - 14;
	const wmY = bodyY + bodyH + 6;
	const safeDelay = Math.max(0, Math.round(Number(delayMs) || 0));

	return [
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${slotW} ${height}" width="${slotW}" height="${height}" role="img" aria-label="${escapeXml(copy.ariaLabel)}">`,
		styleBlock,
		"  <defs>",
		`    <clipPath id="cta-clip"><path d="${cardPath}" /></clipPath>`,
		`    <radialGradient id="cta-wash-${normPlatform}" cx="14%" cy="8%" r="74%" fx="14%" fy="8%"><stop class="cta-wash-peak-${normPlatform}" offset="0%" /><stop class="cta-wash-mid-${normPlatform}" offset="48%" /><stop class="cta-wash-end-${normPlatform}" offset="100%" /></radialGradient>`,
		"  </defs>",
		`  <g class="tile" style="--d:${safeDelay}ms">`,
		`    <path class="cta-card cta-card-${normPlatform}" d="${cardPath}" />`,
		'    <g clip-path="url(#cta-clip)">',
		`      <rect x="${bodyX}" y="${bodyY}" width="${bodyW}" height="${bodyH}" fill="url(#cta-wash-${normPlatform})" />`,
		`      <g transform="translate(${wmX}, ${wmY})">`,
		`        <path class="cta-watermark-${normPlatform} ${copy.wmAnimClass}" d="${buildM3EShape(copy.watermarkKind, 0, 0, 54)}" />`,
		"      </g>",
		`      <g transform="translate(${cx}, ${cy})">`,
		'        <g class="medallion-in">',
		`          <path class="cta-slot-${normPlatform} ${copy.frameAnimClass}" d="${buildM3EShape(copy.medallionKind, 0, 0, 22)}" />`,
		`          <g class="${copy.iconAnimClass}">${copy.iconCentered}</g>`,
		"        </g>",
		"      </g>",
		'      <g class="copy-in">',
		`        <text class="font cta-title cta-title-${normPlatform}" x="${textX}" y="${titleY}">${escapeXml(safeTitle)}</text>`,
		`        <text class="font cta-sub cta-sub-${normPlatform}" x="${textX}" y="${subY}">${escapeXml(safeSub)}</text>`,
		`        <rect class="cta-pill-${normPlatform}" x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="${pillRx}" />`,
		`        <text class="font cta-pill-text-${normPlatform}" x="${pillCenterX}" y="${pillTextY}" text-anchor="middle">${escapeXml(copy.pillLabel)}</text>`,
		"      </g>",
		"    </g>",
		"  </g>",
		"</svg>",
		"",
	].join("\n");
}

function renderClassicCard({
	normPlatform,
	copy,
	styleBlock,
	hasMonthlySponsors,
}) {
	const width = hasMonthlySponsors ? 304 : 340;
	const height = hasMonthlySponsors ? 56 : 60;
	const cx = hasMonthlySponsors ? 28 : 30;
	const cy = height / 2;
	const pillW = resolvePillWidth(copy.pillLabel, false, hasMonthlySponsors);
	const pillH = 26;
	const pillRx = 13;
	const pillX = width - pillW - 12;
	const pillY = (height - pillH) / 2;
	const pillCenterX = (pillX + pillW / 2).toFixed(1);
	const textX = cx + 28;
	const availW = Math.max(48, pillX - textX - 10);
	const safeTitle = truncateToPixelWidth(copy.title, availW, 13, true);
	const safeSub = truncateToPixelWidth(copy.subtitle, availW, 11, false);
	const titleY = hasMonthlySponsors ? "24" : "25.5";
	const subY = hasMonthlySponsors ? "40" : "42";
	const pillTextY = hasMonthlySponsors ? "32.2" : "34.2";

	return [
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeXml(copy.ariaLabel)}">`,
		styleBlock,
		`  <rect class="cta-card" x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="12" />`,
		`  <circle class="cta-slot-${normPlatform}" cx="${cx}" cy="${cy}" r="16" pathLength="96" />`,
		`  <g transform="translate(${cx}, ${cy})">${copy.iconCentered}</g>`,
		`  <text class="font cta-title" x="${textX}" y="${titleY}">${escapeXml(safeTitle)}</text>`,
		`  <text class="font cta-sub" x="${textX}" y="${subY}">${escapeXml(safeSub)}</text>`,
		`  <rect class="cta-pill-${normPlatform}" x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="${pillRx}" />`,
		`  <text class="font cta-pill-text-${normPlatform}" x="${pillCenterX}" y="${pillTextY}" text-anchor="middle">${escapeXml(copy.pillLabel)}</text>`,
		"</svg>",
		"",
	].join("\n");
}

export function renderPlatformCardSvg(
	platform,
	{
		hasMonthlySponsors = false,
		theme = DEFAULT_THEME,
		mode = "auto",
		position = "solo",
		width = EXPRESSIVE_CARD_WIDTH,
		delayMs = null,
	} = {},
) {
	void position;
	const resolvedTheme = normalizeTheme(theme);
	const normPlatform = normalizePlatform(platform);
	const copy = resolvePlatformCardCopy(normPlatform, hasMonthlySponsors);
	const styleBlock = renderCardStyle(resolvedTheme, mode, normPlatform);
	if (resolvedTheme === SVG_THEMES.EXPRESSIVE) {
		return renderExpressiveCard({
			normPlatform,
			copy,
			styleBlock,
			hasMonthlySponsors,
			width,
			delayMs: delayMs ?? copy.defaultDelayMs,
		});
	}
	return renderClassicCard({
		normPlatform,
		copy,
		styleBlock,
		hasMonthlySponsors,
	});
}
