// @ts-check
import { defineRule } from "@oxlint/plugins";

/** @typedef {import("@oxlint/plugins").ESTree.Statement} Statement */
/** @typedef {import("@oxlint/plugins").ESTree.Expression} Expression */
/** @typedef {import("@oxlint/plugins").ESTree.CatchClause} CatchClause */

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
 * Reports every function's NPath as `npath N`, where the function starts. oxlint's own complexity rule reports a
 * function at the same place, so the two numbers can be joined.
 */
export const npathRule = defineRule({
	meta: {
		type: "suggestion",
		docs: { description: "Report each function's NPath, the number of paths through it." },
		messages: { npath: "npath {{npath}}" },
	},
	createOnce(context) {
		/**
		 * The operators of each function being walked, the innermost function last.
		 * @type {Array<Array<number>>}
		 */
		const functions = [];
		const enter = () => {
			functions.push([]);
		};
		/** @param {import("@oxlint/plugins").ESTree.Function | import("@oxlint/plugins").ESTree.ArrowFunctionExpression} node */
		const exit = (node) => {
			const operators = functions.pop();
			// Neither is ever missing: enter added the list, and a signature without a body is another type of node.
			if (operators !== undefined && node.body !== null) {
				context.report({ node, messageId: "npath", data: { npath: npathOf(node.body, operators) } });
			}
		};
		/** @param {{ readonly start: number }} node */
		const operator = (node) => {
			functions.at(-1)?.push(node.start);
		};
		return {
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
