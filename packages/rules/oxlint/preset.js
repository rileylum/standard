// @ts-check
/** @typedef {NonNullable<import("oxlint").OxlintConfig["rules"]>} Rules */
import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

/**
 * A JS plugin shipped beside this file. Plugins and the preset are JavaScript, not TypeScript: Node won't strip
 * types from files under node_modules, which is where a consumer's install puts them.
 * @param {string} name
 * @param {string} path
 */
const plugin = (name, path) => ({ name, specifier: new URL(path, import.meta.url).href });

/** Effect v3-era packages that v4 folded into effect itself (decision 9). */
const oldEffectPackages = ["@effect/platform", "@effect/rpc", "@effect/cluster", "@effect/sql"].map((name) => ({
	name,
	message: `${name} is an Effect v3 package; Effect 4 ships it inside effect (effect/unstable/*).`,
}));
const oldEffectPatterns = [
	{
		group: ["@effect/platform/*", "@effect/rpc/*", "@effect/cluster/*", "@effect/sql/*", "@effect/sql-*"],
		message: "This is an Effect v3 package; Effect 4 ships it inside effect (effect/unstable/*).",
	},
];
const processImports = ["node:child_process", "child_process", "node-pty"].map((name) => ({
	name,
	message: `${name} spawns processes, which only platform/ may do; use its process service.`,
}));

/**
 * Ambient effects only platform/ may reach (decisions 7, 20).
 * @type {Rules}
 */
const restricted = {
	"no-console": "error",
	"no-restricted-properties": [
		"error",
		{ object: "process", property: "env", message: "process.env is read outside platform/." },
		{ object: "Date", property: "now", message: "Date.now is read outside platform/." },
	],
	"no-restricted-globals": [
		"error",
		{ name: "fetch", message: "The global fetch is called outside platform/." },
	],
	"no-restricted-imports": ["error", { paths: [...oldEffectPackages, ...processImports], patterns: oldEffectPatterns }],
};

/**
 * Inside platform/ the ambient effects are allowed; the old Effect packages stay banned.
 * @type {Rules}
 */
const platformAllowed = {
	"no-console": "off",
	"no-restricted-properties": "off",
	"no-restricted-globals": "off",
	"no-restricted-imports": ["error", { paths: oldEffectPackages, patterns: oldEffectPatterns }],
};

/**
 * Decision 17's size limits.
 * @type {Rules}
 */
const size = {
	complexity: ["error", { max: 12 }],
	"max-depth": ["error", { max: 4 }],
	"max-params": ["error", { max: 4 }],
	"max-lines-per-function": ["error", { max: 80, skipBlankLines: true, skipComments: true }],
	"max-lines": ["error", { max: 400, skipBlankLines: true, skipComments: true }],
};

/**
 * The vendored anti-slop rules (plugins/anti-slop/UPSTREAM.md).
 * @type {Rules}
 */
const antiSlop = {
	"anti-slop/no-module-mocking": "error",
	"anti-slop/no-runtime-typeof": "error",
	"anti-slop/no-shape-in-symbol-names": "error",
	"anti-slop/no-unknown-parameters": "error",
	"anti-slop/require-safety-comment-for-type-assertion": "error",
	"anti-slop-effect/no-manual-effect-error-tag": "error",
	"anti-slop-effect/no-manual-tag-comparison": "error",
	"anti-slop-effect/no-manual-tagged-construction": "error",
	"anti-slop-effect/no-service-constructor-imports": "error",
	"anti-slop-effect/prefer-effect-match": "error",
};

/**
 * The standard's oxlint preset: Cloudflare's config, decision 17's size limits, the platform boundary,
 * the Effect v4 and barrel bans, and the vendored anti-slop rules. check runs it with `oxlint -c`.
 */
export default defineConfig({
	extends: [cloudflare],
	env: cloudflare.env,
	ignorePatterns: cloudflare.ignorePatterns,
	jsPlugins: [
		plugin("anti-slop", "./plugins/anti-slop/index.js"),
		plugin("anti-slop-effect", "./plugins/anti-slop/effect/index.js"),
		plugin("standard", "./plugins/standard/index.js"),
	],
	rules: {
		...size,
		...restricted,
		...antiSlop,
		"standard/no-export-all": "error",
		"standard/no-root-reexport": "error",
		// Off until its run on Effect code is judged (design P6; UPSTREAM.md records the run).
		"quality/no-object-parameters": "off",
	},
	overrides: [
		{ files: ["**/platform/**"], rules: platformAllowed },
	],
});
