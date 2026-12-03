import { eslintCompatPlugin } from "@oxlint/plugins";

import { noModuleMockingRule } from "./rules/no-module-mocking.js";
import { noRuntimeTypeofRule } from "./rules/no-runtime-typeof.js";
import { noForbiddenTermInSymbolNamesRule } from "./rules/no-shape-in-symbol-names.js";
import { noUnknownParametersRule } from "./rules/no-unknown-parameters.js";
import { requireSafetyCommentForTypeAssertionRule } from "./rules/require-safety-comment-for-type-assertion.js";

/**
 * The anti-slop rules @cloudflare/oxlint-config does not already carry (its nkzw base ships the others as
 * quality/*). See UPSTREAM.md for what was left out and why.
 */
const antiSlopPlugin = eslintCompatPlugin({
	meta: { name: "anti-slop" },
	rules: {
		"no-module-mocking": noModuleMockingRule,
		"no-runtime-typeof": noRuntimeTypeofRule,
		"no-shape-in-symbol-names": noForbiddenTermInSymbolNamesRule,
		"no-unknown-parameters": noUnknownParametersRule,
		"require-safety-comment-for-type-assertion": requireSafetyCommentForTypeAssertionRule,
	},
});

export default antiSlopPlugin;
