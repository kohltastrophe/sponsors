#!/usr/bin/env node
/**
 * Zero-dependency node24 GitHub Action and CLI for generating light/dark-aware
 * Sponsors walls and platform CTA SVGs onto an orphan branch.
 */
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { main } from "./src/cli.mjs";

export { fetchAvatarDataUri, populateAvatars } from "./src/avatars.mjs";
export { main, parseCliArgs } from "./src/cli.mjs";
export {
	ACTIVE_WINDOW_DAYS,
	ALLOWED_SPONSOR_HOSTS,
	ANONYMOUS_NAMES,
	CURRENCY_TO_USD,
	DEFAULT_EXTRA_PATH,
	DEFAULT_FUNDING_PATH,
	DEFAULT_KOFI_URL,
	DEFAULT_MAX_SVG_BYTES,
	DEFAULT_THEME,
	EMAIL_DOMAINS_IGNORE,
	expandAllowedHosts,
	extractGitHubHandle,
	FEATURED_THRESHOLD,
	GRAPHQL_URL,
	getInput,
	KOFI_TEST_EMAIL,
	KOFI_TEST_EMAIL_SHA256,
	KOFI_TEST_TRANSACTION_ID,
	KOFI_TIER_PRICES,
	loadSponsorsConfig,
	normalizePlatform,
	normalizeTheme,
	normalizeTierLabelAlign,
	OPENCOLLECTIVE_GRAPHQL_URL,
	PLATFORMS,
	SVG_THEMES,
	Sponsor,
	SponsorsConfig,
	TIER_PRESETS,
	USER_AGENT,
} from "./src/config.mjs";
export { loadFundingDefaults, parseFundingFile } from "./src/funding.mjs";
export {
	buildGitEnv,
	gitIdentityEnv,
	publishToBranch,
	readBranchFile,
	resolveGitTokens,
	syncBranchRef,
} from "./src/git.mjs";
export {
	cleanDisplayName,
	collectActiveRecords,
	extractRobloxTag,
	extractSponsorIdentity,
	ingestKofiPayload,
	isAnonymousName,
	isExpired,
	kofiProfileUrl,
	loadExtraSponsors,
	parseExtraEntries,
	parseIsoDatetime,
	probeGravatarUrl,
	pruneExtraSponsorsFile,
	resolveKofiTierDollars,
	resolveRobloxProfile,
	sanitizeSponsorUrl,
} from "./src/kofi.mjs";
export {
	buildDemoSponsors,
	canonicalSponsorKey,
	hasRecurringSponsors,
	mergeSponsors,
} from "./src/merge.mjs";
export {
	buildGraphqlQuery,
	fetchOpenCollectiveSponsors,
	fetchSponsors,
	GRAPHQL_QUERY,
	GRAPHQL_USER_ONLY_QUERY,
	nodeToSponsor,
	OPENCOLLECTIVE_QUERY,
	postGraphql,
	resolveToken,
} from "./src/providers.mjs";
export { renderPlatformCardSvg } from "./src/svg-cards.mjs";
export {
	buildAsymmetricRectPath,
	buildM3EShape,
	escapeXml,
	estimatePixelWidth,
	estimateVisualWidth,
	firstInitial,
	truncateLabel,
	truncateToPixelWidth,
	validateDataUri,
} from "./src/svg-shapes.mjs";
export {
	renderCardStyle,
	renderStyle,
	renderWallStyle,
	SVG_STYLE,
} from "./src/svg-styles.mjs";
export {
	renderEmptySvg,
	renderSponsorsSvg,
	renderTierSection,
	resolveTierGroups,
	sortSponsors,
} from "./src/svg-wall.mjs";

function isExecutedDirectly() {
	const entry = process.argv[1];
	if (!entry) return false;
	try {
		return import.meta.url === pathToFileURL(realpathSync(entry)).href;
	} catch {
		return import.meta.url === pathToFileURL(entry).href;
	}
}

if (isExecutedDirectly()) {
	main(process.argv.slice(2)).then(
		(code) => process.exit(code),
		(err) => {
			process.stderr.write(`${err?.stack || err}\n`);
			process.exit(1);
		},
	);
}
