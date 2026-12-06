import { normalizePlatform } from "./config.mjs";
import {
	buildAsymmetricRectPath,
	buildM3EShape,
	escapeXml,
	estimatePixelWidth,
	truncateToPixelWidth,
} from "./svg-shapes.mjs";
import { renderCardStyle } from "./svg-styles.mjs";

const CARD_WIDTH = 422;

const ICONS = {
	github: `<path class="cta-icon-github" transform="translate(-6.8, -6.5) scale(0.85)" d="M7.655 14.916v-.001h-.002l-.006-.003-.018-.01a22.066 22.066 0 0 1-3.744-2.584C2.045 10.731 0 8.35 0 5.5 0 2.836 2.086 1 4.25 1 5.797 1 7.153 1.802 8 3.02 8.847 1.802 10.203 1 11.75 1 13.914 1 16 2.836 16 5.5c0 2.85-2.044 5.231-3.886 6.818a22.094 22.094 0 0 1-3.433 2.414 7.152 7.152 0 0 1-.31.17l-.018.01-.008.004a.75.75 0 0 1-.69 0Z" />`,
	kofi: `<path class="cta-icon-kofi" fill-rule="evenodd" transform="translate(-6.75, -8.125)" d="M1 3.5A1 1 0 0 1 2 2.5h9.5a1 1 0 0 1 1 1V4.5h1.25a2.75 2.75 0 0 1 0 5.5H12.4A4.5 4.5 0 0 1 8 13.75H5.5A4.5 4.5 0 0 1 1 9.25V3.5ZM12.5 6v2.5h1.25a1.25 1.25 0 0 0 0-2.5H12.5ZM6.75 10.9c.38-.24 2.85-1.85 2.85-3.7 0-1.05-.8-1.82-1.75-1.82-.48 0-.86.24-1.1.6-.24-.36-.62-.6-1.1-.6-.95 0-1.75.77-1.75 1.82 0 1.85 2.47 3.46 2.85 3.7Z" />`,
	opencollective: `<path class="cta-icon-opencollective" d="M 4.63 -5.52 A 7.2 7.2 0 1 0 4.63 5.52 L 2.89 3.45 A 4.5 4.5 0 1 1 2.89 -3.45 Z" /><path class="cta-icon-opencollective" fill-opacity="0.55" d="M 6.11 -3.82 A 7.2 7.2 0 0 1 6.11 3.82 L 3.82 2.38 A 4.5 4.5 0 0 0 3.82 -2.38 Z" />`,
	polar: `<path class="cta-icon-polar" d="M 0 -7.5 C 1.2 -2.4 2.4 -1.2 7.5 0 C 2.4 1.2 1.2 2.4 0 7.5 C -1.2 2.4 -2.4 1.2 -7.5 0 C -2.4 -1.2 -1.2 -2.4 0 -7.5 Z" />`,
	patreon: `<path class="cta-icon-patreon" fill-rule="evenodd" d="M -6.5 -6.5 h 2.6 v 13 h -2.6 Z M 2 -6.5 a 4.5 4.5 0 1 0 0 9 a 4.5 4.5 0 1 0 0 -9 Z" />`,
};

const mkSpec = (
	ariaLabel, activeTitle, emptyTitle, activeSubtitle, emptySubtitle, pillLabel,
	watermarkKind, medallionKind, wmAnimClass, frameAnimClass, iconAnimClass, defaultDelayMs, iconCentered,
) => ({
	ariaLabel, activeTitle, emptyTitle, activeSubtitle, emptySubtitle, pillLabel,
	watermarkKind, medallionKind, wmAnimClass, frameAnimClass, iconAnimClass, defaultDelayMs, iconCentered,
});

const PLATFORM_CARD_SPECS = Object.freeze({
	github: mkSpec(
		"Sponsor on GitHub Sponsors", "GitHub Sponsors", "Be the first sponsor",
		"Monthly & one-time tiers", "Get featured across every repo", "Sponsor",
		"softBurst", "cookie9", "wm-spin-cw", "frame-spin-ccw", "icon-pulse-github", 0, ICONS.github,
	),
	kofi: mkSpec(
		"Support on Ko-fi", "Ko-fi", "Be the first on Ko-fi",
		"0% fee tips & memberships", "0% fee · tag @github for avatar", "Support",
		"clover4", "flower", "wm-spin-ccw", "frame-spin-cw", "icon-float-kofi", 50, ICONS.kofi,
	),
	opencollective: mkSpec(
		"Back on OpenCollective", "OpenCollective", "Back OpenCollective",
		"Transparent OSS funding", "Transparent OSS funding", "Contribute",
		"sunny", "puffyDiamond", "wm-spin-cw", "frame-spin-ccw", "icon-breathe", 100, ICONS.opencollective,
	),
	polar: mkSpec(
		"Subscribe on Polar", "Polar", "Polar",
		"Open-source funding & tiers", "Open-source funding & tiers", "Sponsor",
		"softBurst", "gem", "wm-spin-ccw", "frame-spin-cw", "icon-breathe", 150, ICONS.polar,
	),
	patreon: mkSpec(
		"Support on Patreon", "Patreon", "Patreon",
		"Monthly memberships", "Monthly memberships", "Become a patron",
		"clover4", "arch", "wm-spin-cw", "frame-breathe", "icon-breathe", 200, ICONS.patreon,
	),
});

const resolvePillWidth = (label) => Math.max(80, Math.round(estimatePixelWidth(label, 12, true) + 32));

export function renderPlatformCardSvg(
	platform,
	{ hasMonthlySponsors = false, mode = "auto", width = CARD_WIDTH, delayMs = null } = {},
) {
	const p = normalizePlatform(platform);
	if (!Object.hasOwn(PLATFORM_CARD_SPECS, p)) throw new Error(`Unsupported platform '${p}'`);
	const spec = PLATFORM_CARD_SPECS[p];
	const title = hasMonthlySponsors ? spec.activeTitle : spec.emptyTitle;
	const subtitle = hasMonthlySponsors ? spec.activeSubtitle : spec.emptySubtitle;
	const styleBlock = renderCardStyle(p, mode);
	const rawW = Number(width);
	const slotW = Math.max(280, Math.round(Number.isFinite(rawW) && rawW > 0 ? rawW : CARD_WIDTH));
	const bodyW = slotW - 8;
	const pillW = resolvePillWidth(spec.pillLabel);
	const pillX = 4 + bodyW - pillW - 16;
	const pillCxNum = pillX + pillW / 2;
	const pillCx = pillCxNum.toFixed(1);
	const availW = Math.max(60, pillX - 76 - 12);
	const cardPath = buildAsymmetricRectPath(4, 1, bodyW, 88, { tl: 20, tr: 20, br: 20, bl: 20 });
	const rawD = Number(delayMs ?? spec.defaultDelayMs);
	const safeDelay = Math.max(0, Math.round(Number.isFinite(rawD) ? rawD : 0));

	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${slotW} 90" width="${slotW}" height="90" role="img" aria-label="${escapeXml(spec.ariaLabel)}">
${styleBlock}
  <defs>
    <clipPath id="cta-clip"><path d="${cardPath}" /></clipPath>
    <radialGradient id="cta-wash-${p}" cx="14%" cy="8%" r="74%" fx="14%" fy="8%"><stop class="cta-wash-peak-${p}" offset="0%" /><stop class="cta-wash-mid-${p}" offset="48%" /><stop class="cta-wash-end-${p}" offset="100%" /></radialGradient>
  </defs>
  <g transform="translate(${slotW / 2}, 45)">
    <g class="tile" style="--d:${safeDelay}ms">
      <g transform="translate(${-slotW / 2}, -45)">
        <path class="cta-card cta-card-${p}" d="${cardPath}" />
        <g clip-path="url(#cta-clip)">
          <rect x="4" y="1" width="${bodyW}" height="88" fill="url(#cta-wash-${p})" />
          <g transform="translate(${4 + bodyW - 14}, 95)">
            <path class="cta-watermark-${p} ${spec.wmAnimClass}" d="${buildM3EShape(spec.watermarkKind, 0, 0, 54)}" />
          </g>
          <g transform="translate(42, 45)">
            <g class="medallion-in">
              <path class="cta-slot-${p} ${spec.frameAnimClass}" d="${buildM3EShape(spec.medallionKind, 0, 0, 22)}" />
              <g class="${spec.iconAnimClass}">${spec.iconCentered}</g>
            </g>
          </g>
          <g class="copy-in">
            <text class="font cta-title cta-title-${p}" x="76" y="40">${escapeXml(truncateToPixelWidth(title, availW, 16, true))}</text>
            <text class="font cta-sub cta-sub-${p}" x="76" y="60">${escapeXml(truncateToPixelWidth(subtitle, availW, 12, false))}</text>
          </g>
          <g transform="translate(${pillCx}, 45)">
            <g class="pill-in">
              <g transform="translate(${(-pillCxNum).toFixed(1)}, -45)">
                <rect class="cta-pill-${p}" x="${pillX}" y="29" width="${pillW}" height="32" rx="16" />
                <text class="font cta-pill-text-${p}" x="${pillCx}" y="49.2" text-anchor="middle">${escapeXml(spec.pillLabel)}</text>
              </g>
            </g>
          </g>
        </g>
      </g>
    </g>
  </g>
</svg>
`;
}
