#!/usr/bin/env node
/**
 * Zero-dependency node24 GitHub Action and CLI for generating light/dark-aware
 * Sponsors walls and platform CTA SVGs onto an orphan branch.
 */
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { main } from "./src/cli.mjs";

export * from "./src/avatars.mjs";
export * from "./src/cli.mjs";
export * from "./src/config.mjs";
export * from "./src/funding.mjs";
export * from "./src/git.mjs";
export * from "./src/kofi.mjs";
export * from "./src/merge.mjs";
export * from "./src/providers.mjs";
export * from "./src/svg-cards.mjs";
export * from "./src/svg-shapes.mjs";
export * from "./src/svg-styles.mjs";
export * from "./src/svg-wall.mjs";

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
