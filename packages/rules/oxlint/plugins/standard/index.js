// @ts-check
import { defineRule, eslintCompatPlugin } from "@oxlint/plugins";
import { npathRule } from "./npath.js";

/** Every export names what it exports, so a module's surface is readable from its index.ts. */
export const noExportAllRule = defineRule({
	meta: {
		type: "problem",
		docs: { description: "Disallow `export * from` and `export * as x from`." },
		messages: {
			exportAll:
				"`export *` re-exports everything {{source}} exports, so this module's surface changes whenever that file does.",
		},
	},
	createOnce(context) {
		return {
			ExportAllDeclaration(node) {
				context.report({ node, messageId: "exportAll", data: { source: node.source.value } });
			},
		};
	},
});

const ROOT_FILE = /^(?:src\/)?index\.[cm]?[jt]sx?$/u;

/**
 * Whether a file is the project's root file: index.ts or src/index.ts, relative to where oxlint runs.
 * @param {string} filename
 * @param {string} cwd
 * @returns {boolean}
 */
function isRootFile(filename, cwd) {
	const prefix = cwd.endsWith("/") ? cwd : `${cwd}/`;
	const path = filename.replaceAll("\\", "/");
	return path.startsWith(prefix) && ROOT_FILE.test(path.slice(prefix.length));
}

/**
 * No root barrels. A module's own index.ts may re-export its internals; only the project's root
 * file (index.ts or src/index.ts) may not. The rule decides this itself: the preset's override globs resolve
 * from the preset's folder, not the project's.
 */
export const noRootReexportRule = defineRule({
	meta: {
		type: "problem",
		docs: { description: "Disallow re-exports (`export { x } from`) in a project's root file." },
		messages: {
			rootReexport:
				"A root file re-exports {{source}}, which makes it a barrel over the project's modules.",
		},
	},
	create(context) {
		if (!isRootFile(context.filename, context.cwd)) {
			return {};
		}
		return {
			ExportNamedDeclaration(node) {
				if (node.source === null) {
					return;
				}
				context.report({ node, messageId: "rootReexport", data: { source: node.source.value } });
			},
		};
	},
});

/**
 * Rules the standard adds where oxlint has no built-in (oxlint has no no-restricted-syntax). The preset leaves npath
 * out: it reports a number and a name for every function, as advice, and must never gate a project's code.
 */
const standardPlugin = eslintCompatPlugin({
	meta: { name: "standard" },
	rules: {
		"no-export-all": noExportAllRule,
		"no-root-reexport": noRootReexportRule,
		npath: npathRule,
	},
});

export default standardPlugin;
