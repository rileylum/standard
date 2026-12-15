// @ts-check
import { defineRule } from "@oxlint/plugins";
import { functionNames } from "./names.js";

/** @typedef {import("@oxlint/plugins").ESTree.Statement} Statement */
/** @typedef {import("@oxlint/plugins").ESTree.Expression} Expression */
/** @typedef {import("@oxlint/plugins").ESTree.CatchClause} CatchClause */
/** @typedef {import("@oxlint/plugins").ESTree.Function | import("@oxlint/plugins").ESTree.ArrowFunctionExpression} FunctionNode */
/** @typedef {import("./names.js").Named} Named */

/** The highest NPath reported, which keeps it a safe integer: a function at it has at least that many paths. */
const CAP = 1_000_000_000;

/**
 * A function's NPath, the number of paths through it: statements in a row multiply, and branches add. Each `&&`, `||`,
 * `??` and `?:` adds one, except in a `for`'s first and last parts and in a `case`'s test; `?.`, `&&=`, `||=` and
 * `??=` add none.
 * @param {Statement | Expression} body an arrow function's may be an expression
 * @param {ReadonlyArray<number>} operators where each of those operators starts, without the ones in functions inside it
 * @returns {number}
 */
function npathOf(body, operators) {
	/** @param {{ readonly start: number, readonly end: number } | null} part */
	const operatorsIn = (part) =>
		part === null ? 0 : operators.filter((start) => start >= part.start && start < part.end).length;

	/** @param {ReadonlyArray<Statement>} statements */
	const sequence = (statements) => statements.reduce((product, statement) => product * paths(statement), 1);

	/**
	 * @param {Statement | CatchClause | null} part
	 * @param {number} missing what it counts when it isn't there
	 */
	const optional = (part, missing) => (part === null ? missing : paths(part));

	/**
	 * @param {Statement | CatchClause | Expression} part
	 * @returns {number}
	 */
	const paths = (part) => {
		switch (part.type) {
			case "BlockStatement":
				return sequence(part.body);
			case "LabeledStatement":
			case "CatchClause":
				return paths(part.body);
			case "IfStatement":
				return paths(part.consequent) + optional(part.alternate, 1) + operatorsIn(part.test);
			case "ForStatement":
			case "WhileStatement":
			case "DoWhileStatement":
				return paths(part.body) + 1 + operatorsIn(part.test);
			case "ForInStatement":
			case "ForOfStatement":
				return paths(part.body) + 1 + operatorsIn(part.right);
			case "SwitchStatement": {
				const cases = part.cases.reduce((sum, { consequent }) => sum + sequence(consequent), 0);
				const withoutDefault = Number(part.cases.every(({ test }) => test !== null));
				return cases + withoutDefault + operatorsIn(part.discriminant);
			}
			case "TryStatement":
				return (paths(part.block) + optional(part.handler, 0)) * optional(part.finalizer, 1);
			default:
				return 1 + operatorsIn(part);
		}
	};

	// The parameters count as a declaration before the body: their defaults hold operators too.
	const parameters = 1 + operatorsIn({ start: 0, end: body.start });
	return Math.min(parameters * paths(body), CAP);
}

/**
 * Reports every function's NPath and name as `npath N <name>`, where the function starts. oxlint's own complexity rule
 * reports a function at the same place, so the two can be joined. The name goes in the message because nothing else a
 * plugin reports reaches oxlint's JSON. It is the rest of the message, whatever is in it.
 */
export const npathRule = defineRule({
	meta: {
		type: "suggestion",
		docs: { description: "Report each function's NPath, the number of paths through it, and its name." },
		messages: { npath: "npath {{npath}} {{name}}" },
	},
	createOnce(context) {
		/** Names the functions of the file being walked. */
		let nameOf = functionNames(context);
		/**
		 * The name and the operators of each function being walked, the innermost function last.
		 * @type {Array<Named & { readonly operators: Array<number> }>}
		 */
		const functions = [];
		/** @param {FunctionNode} node */
		const enter = (node) => {
			functions.push({ ...nameOf(node, functions.at(-1)), operators: [] });
		};
		/** @param {FunctionNode} node */
		const exit = (node) => {
			const walked = functions.pop();
			// Neither is ever missing: enter added the entry, and a signature without a body is another type of node.
			if (walked !== undefined && node.body !== null) {
				const npath = npathOf(node.body, walked.operators);
				context.report({ node, messageId: "npath", data: { npath, name: walked.name } });
			}
		};
		/** @param {{ readonly start: number }} node */
		const operator = (node) => {
			functions.at(-1)?.operators.push(node.start);
		};
		return {
			// Each file starts with nothing from the one before: a walk that an error stopped leaves functions behind, which
			// would be around those of this file, and what names are worked out from holds on to the other file's nodes.
			Program() {
				functions.length = 0;
				nameOf = functionNames(context);
			},
			FunctionDeclaration: enter,
			"FunctionDeclaration:exit": exit,
			FunctionExpression: enter,
			"FunctionExpression:exit": exit,
			ArrowFunctionExpression: enter,
			"ArrowFunctionExpression:exit": exit,
			LogicalExpression: operator,
			ConditionalExpression: operator,
		};
	},
});
