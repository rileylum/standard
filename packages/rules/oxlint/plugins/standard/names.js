// @ts-check

/** @typedef {import("@oxlint/plugins").ESTree.Node} Node */
/** @typedef {import("@oxlint/plugins").ESTree.MemberExpression} MemberExpression */
/** @typedef {import("@oxlint/plugins").ESTree.CallExpression | import("@oxlint/plugins").ESTree.NewExpression} Call */
/** @typedef {import("@oxlint/plugins").ESTree.Function | import("@oxlint/plugins").ESTree.ArrowFunctionExpression} FunctionNode */

/**
 * A node with a key: a property of an object, or a method, an accessor or a field of a class.
 * @typedef {Extract<Node, { readonly key: Node, readonly computed: boolean }>} Member
 */

/**
 * Gives a node's source text.
 * @typedef {(node: Node) => string} Source
 */

/**
 * A function's name, and whether that is a title: the call it is passed to and that call's string.
 * @typedef {{ readonly name: string, readonly titled: boolean }} Named
 */

/**
 * The names check --complexity gives functions. Each says where its function is in the file, so that a run before a
 * change and one after it can be paired by name; docs/complexity.md has the rules, and where pairing goes wrong. Worst is
 * a name that goes to another function when code is added beside its own: the two are then paired, and nothing shows it.
 * So of the functions in a variable's value only the first can have the variable's name, and not when it is deep in the
 * value or in a later call of a chain.
 *
 * Naming must also cost little, whatever is in the file: when one file makes oxlint run out of memory, the whole project
 * loses its numbers. So each text is cut before it goes into a name, and what the functions of one call or the members
 * of one class share is worked out once.
 */

/** What joins the parts of a path. */
const SEPARATOR = " › ";

/** Where the path to a function starts when no function is around it. */
const MODULE = "<module>";

/** The most characters in a name. */
const NAME_LENGTH = 300;

/** How many characters a name keeps of a title, or of a key that isn't an identifier. */
const TEXT_LENGTH = 40;

/** What a name or a text ends in when it is cut. */
const CUT = "...";

const CONTROL = /\p{Control}/gu;

/**
 * Half of a surrogate pair, as a string's "\ud800" gives, or a cut between the two. oxlint can't read a message with
 * one, and then drops all that the plugin reports on the file.
 */
const LONE_SURROGATE = /\p{Surrogate}/gu;

/**
 * What an unnamed function is to the node it stands in, when it isn't an argument of a call. For a node that isn't here,
 * a path gives the node's type.
 */
const ROLES = new Map([
	["ArrayExpression", "array element"],
	["ArrowFunctionExpression", "arrow body"],
	["AssignmentPattern", "default"],
	["CallExpression", "iife"],
	["ConditionalExpression", "conditional"],
	["ExportDefaultDeclaration", "default export"],
	["LogicalExpression", "logical"],
	["NewExpression", "iife"],
	["ReturnStatement", "return"],
	["VariableDeclarator", "destructured init"],
]);

/**
 * What is inside parentheses, a type assertion, a `!` or a whole `?.` chain; null for any other node. Names look past
 * them.
 * @param {Node} node
 * @returns {Node | null}
 */
function wrapped(node) {
	switch (node.type) {
		case "ChainExpression":
		case "ParenthesizedExpression":
		case "TSAsExpression":
		case "TSInstantiationExpression":
		case "TSNonNullExpression":
		case "TSSatisfiesExpression":
		case "TSTypeAssertion":
			return node.expression;
		default:
			return null;
	}
}

/**
 * @param {Node} node
 * @returns {Node}
 */
function unwrap(node) {
	const inner = wrapped(node);
	return inner === null ? node : unwrap(inner);
}

/**
 * The node that a node stands in, past what it is wrapped in.
 * @param {Node} node
 * @returns {Node}
 */
function holderOf(node) {
	let holder = node.parent ?? node;
	while (holder.parent !== null && wrapped(holder) !== null) {
		holder = holder.parent;
	}
	return holder;
}

/**
 * @param {string} name
 * @returns {string}
 */
function cutName(name) {
	return name.length > NAME_LENGTH ? `${name.slice(0, NAME_LENGTH - CUT.length)}${CUT}` : name;
}

/**
 * A title or a key as names have it, which is how fallow has a title: with a space for each control character, and cut
 * when it is long.
 * @param {string} text
 * @returns {string}
 */
function shortText(text) {
	// A character takes two of a string's places at most, so this has one too many when the text does. No more is read.
	const characters = Array.from(text.slice(0, 2 * (TEXT_LENGTH + 1)).replaceAll(CONTROL, " "));
	return characters.length > TEXT_LENGTH
		? `${characters.slice(0, TEXT_LENGTH).join("").trimEnd()}${CUT}`
		: characters.join("");
}

/**
 * The text of a string, or of a template with nothing to fill in; null for any other node.
 * @param {Node | undefined} node
 * @returns {string | null}
 */
function stringOf(node) {
	// Of a literal's values, only a string is the same as its text.
	if (node?.type === "Literal" && node.value === String(node.value)) {
		return node.value;
	}
	return node?.type === "TemplateLiteral" && node.expressions.length === 0
		? (node.quasis[0]?.value.cooked ?? null)
		: null;
}

/**
 * A member's key: an identifier in full, the text of a string, and anything else as the source has it, in brackets when
 * it is computed. An empty string is as the source has it too, so that no name is empty.
 * @param {Member} member
 * @param {Source} source
 * @returns {string}
 */
function keyText({ computed, key }, source) {
	if (computed) {
		return `[${shortText(source(key))}]`;
	}
	switch (key.type) {
		case "Identifier":
			return key.name;
		case "PrivateIdentifier":
			return `#${key.name}`;
		default:
			return shortText(stringOf(key) || source(key));
	}
}

/**
 * The property a member expression reads: `.name`, `.#name`, or `[…]` when it is computed.
 * @param {MemberExpression} expression
 * @returns {string}
 */
function propertyText({ computed, property }) {
	if (computed) {
		return "[…]";
	}
	return property.type === "PrivateIdentifier" ? `.#${property.name}` : `.${property.name}`;
}

/**
 * `a.b.c`: an identifier, `this` or `super`, and the properties read from it by name. Null for any other expression.
 * @param {Node} node
 * @returns {string | null}
 */
function chainText(node) {
	const inner = unwrap(node);
	switch (inner.type) {
		case "Identifier":
			return inner.name;
		case "ThisExpression":
			return "this";
		case "Super":
			return "super";
		case "MemberExpression": {
			const object = inner.computed ? null : chainText(inner.object);
			return object === null ? null : `${object}${propertyText(inner)}`;
		}
		default:
			return null;
	}
}

/**
 * What is called first when each call calls what the one before it gives, as `f` is in `f(…)(…)`, and a `()` for each
 * call but the last.
 * @param {Node} callee what the last of the calls calls
 */
function firstCalled(callee) {
	let first = unwrap(callee);
	let calls = 0;
	while (first.type === "CallExpression") {
		first = unwrap(first.callee);
		calls += 1;
	}
	return { first, calls: "()".repeat(calls) };
}

/**
 * What a call calls, as a path has it: `a.b.c` in full, and only the end of anything else, such as `.map` or `f()`.
 * @param {Node} callee
 * @returns {string}
 */
function calleeText(callee) {
	const { calls, first } = firstCalled(callee);
	const end = first.type === "MemberExpression" ? propertyText(first) : `<${first.type}>`;
	return `${chainText(first) ?? end}${calls}`;
}

/**
 * Whether a value is what a call gives, awaited or not, or is read from that.
 * @param {Node | null} value
 * @returns {boolean}
 */
function isFromCall(value) {
	const inner = value === null ? null : unwrap(value);
	switch (inner?.type) {
		case "CallExpression":
		case "ImportExpression":
		case "NewExpression":
			return true;
		case "MemberExpression":
			return isFromCall(inner.object);
		case "AwaitExpression":
		case "YieldExpression":
			return isFromCall(inner.argument);
		default:
			return false;
	}
}

/**
 * Whether a call is a later one of a chain, as the second is in `xs.map(f).filter(g)`: it calls a method of what another
 * call gives.
 * @param {Call} call
 * @returns {boolean}
 */
function isChained(call) {
	const { first } = firstCalled(call.callee);
	return first.type === "MemberExpression" && isFromCall(first.object);
}

/**
 * `it.effect("adds two numbers")`, or `it.each()("adds two numbers")` for `it.each(rows)("adds two numbers")`: a call whose
 * first argument is a string, which test frameworks take a test's title from. Null for any other call, and for one that
 * calls nothing with a name.
 * @param {Call} call
 * @returns {string | null}
 */
function titleOf(call) {
	const title = call.type === "CallExpression" ? stringOf(call.arguments[0]) : null;
	if (title === null) {
		return null;
	}
	const { calls, first } = firstCalled(call.callee);
	const property = first.type === "MemberExpression" && !first.computed ? first.property.name : null;
	const name = chainText(first) ?? property;
	return name === null ? null : `${name}${calls}("${quotedText(title)}")`;
}

/**
 * A title as fallow has it between quotes: with a space for each backtick, and a `\` before each quote.
 * @param {string} title
 * @returns {string}
 */
function quotedText(title) {
	return shortText(title).replaceAll("`", " ").replaceAll('"', String.raw`\"`);
}

/**
 * What the names of a call's functions take from the call: its title, or else what it calls, and which argument each
 * function is, from 1.
 * @param {Call} call
 */
function partsOfCall(call) {
	/** @type {Map<Node, number>} */
	const positions = new Map();
	for (const [index, argument] of call.arguments.entries()) {
		const value = unwrap(argument);
		if (value.type === "ArrowFunctionExpression" || value.type === "FunctionExpression") {
			positions.set(value, index + 1);
		}
	}
	const title = titleOf(call);
	const callee = `${call.type === "NewExpression" ? "new " : ""}${calleeText(call.callee)}`;
	return { title: title === null ? null : cutName(title), callee: cutName(callee), positions };
}

/**
 * The member that a function, or a call, is the value of, if any. One deeper in a member's value, or in its key, isn't
 * the member.
 * @param {Node} value
 * @returns {Member | null}
 */
function memberOf(value) {
	const holder = holderOf(value);
	switch (holder.type) {
		case "AccessorProperty":
		case "MethodDefinition":
		case "Property":
		case "PropertyDefinition":
			return holder.value !== null && unwrap(holder.value) === value ? holder : null;
		default:
			return null;
	}
}

/**
 * The name of a class or an object: a class's own, or that of what either is the value of, which can be a variable, what
 * it is assigned to, a key or the default export. Null when it has none.
 * @param {Node} container
 * @param {Source} source
 * @returns {string | null}
 */
function containerName(container, source) {
	if ((container.type === "ClassDeclaration" || container.type === "ClassExpression") && container.id !== null) {
		return container.id.name;
	}
	const holder = holderOf(container);
	switch (holder.type) {
		case "VariableDeclarator":
			return chainText(holder.id);
		case "AssignmentExpression":
			return chainText(holder.left);
		case "AccessorProperty":
		case "Property":
		case "PropertyDefinition":
			return keyText(holder, source);
		case "ExportDefaultDeclaration":
			return "default";
		default:
			return null;
	}
}

/**
 * A function of a node that works out each node's answer once and keeps it.
 * @template {Node} Asked
 * @template {{} | null} Answer
 * @param {(node: Asked) => Answer} answer
 * @returns {(node: Asked) => Answer}
 */
function oncePerNode(answer) {
	/** @type {Map<Asked, Answer>} */
	const answers = new Map();
	return (node) => {
		const kept = answers.get(node);
		if (kept !== undefined) {
			return kept;
		}
		const given = answer(node);
		answers.set(node, given);
		return given;
	};
}

/**
 * Names the functions of one file, each as a rule enters it, in the order they come in. It keeps nodes of the file, so
 * the next file needs a new one.
 * @param {import("@oxlint/plugins").Context} context
 * @returns {(node: FunctionNode, around: Named | undefined) => Named} the name of a function, given that of the one
 *   around it, if any
 */
export function functionNames(context) {
	/** @type {Source} */
	const source = (node) => context.sourceCode.getText(node);

	const callOf = oncePerNode(partsOfCall);

	const containerOf = oncePerNode((/** @type {Node} */ container) => {
		const name = containerName(container, source);
		return name === null ? null : cutName(name);
	});

	/** Where the function that was entered last starts. */
	let lastStart = -1;

	/**
	 * What has to be the value of a variable or a member for the function to go by its name: the function itself, or the
	 * call it is the first argument of, as in `memo(() => …)`. A function with a name of its own takes none from a call.
	 * Nor does any from a later call of a chain, or from a call with a function in what it calls: `kept` is f's name in
	 * `const kept = xs.map(f)`, and must not be g's once that is `xs.map(f).filter(g)` or `[...xs.map(f)].sort(g)`.
	 * @param {FunctionNode} node
	 * @returns {Node}
	 */
	const valueOf = (node) => {
		const holder = holderOf(node);
		if (node.id !== null || holder.type !== "CallExpression" || lastStart >= holder.start) {
			return node;
		}
		return callOf(holder).positions.get(node) === 1 && !isChained(holder) ? holder : node;
	};

	/**
	 * The member a function goes by, if any: its key, and the name of its class or object, null when that has none.
	 * @param {FunctionNode} node
	 */
	const memberParts = (node) => {
		const member = memberOf(valueOf(node));
		if (member === null) {
			return null;
		}
		const { parent } = member;
		const inClass = parent.type === "ClassBody";
		return {
			container: containerOf(inClass ? parent.parent : parent),
			kind: inClass ? "<class>" : "<object>",
			key: node.id?.name ?? keyText(member, source),
		};
	};

	/**
	 * The name the code gives a function, if any; a title isn't one.
	 * @param {FunctionNode} node
	 * @returns {string | null}
	 */
	const ownName = (node) => {
		const member = memberParts(node);
		if (member !== null) {
			return member.container === null ? null : `${member.container}.${member.key}`;
		}
		const holder = holderOf(valueOf(node));
		const variable = holder.type === "VariableDeclarator" ? chainText(holder.id) : null;
		return node.id?.name ?? variable ?? (node.parent.type === "ExportDefaultDeclaration" ? "default" : null);
	};

	/**
	 * The call that a function is passed to, if any.
	 * @param {FunctionNode} node
	 */
	const callAround = (node) => {
		const holder = holderOf(node);
		const call = holder.type === "CallExpression" || holder.type === "NewExpression" ? callOf(holder) : null;
		return call?.positions.has(node) === true ? call : null;
	};

	/**
	 * What a function without a name is where it stands: the last part of its path.
	 * @param {FunctionNode} node
	 * @returns {string}
	 */
	const partOf = (node) => {
		const member = memberParts(node);
		if (member !== null) {
			return `${member.kind}.${member.key}`;
		}
		const call = callAround(node);
		if (call !== null) {
			const position = call.positions.size > 1 ? ` #${call.positions.get(node)}` : "";
			return `${call.title ?? call.callee} callback${position}`;
		}
		const holder = holderOf(node);
		return holder.type === "AssignmentExpression"
			? `${chainText(holder.left) ?? "<target>"} =`
			: (ROLES.get(holder.type) ?? holder.type);
	};

	return (node, around) => {
		const own = ownName(node);
		// A title alone is a name where tests have theirs: at module level, and right inside another such function. Anywhere
		// else, as in `Effect.catchTag("GitFailed", …)`, it is part of a path.
		const isTest = own === null && (around === undefined || around.titled);
		const title = isTest ? (callAround(node)?.title ?? null) : null;
		const name = own ?? title ?? `${around?.name ?? MODULE}${SEPARATOR}${partOf(node)}`;
		lastStart = node.start;
		return { name: cutName(name).replaceAll(LONE_SURROGATE, "\uFFFD"), titled: title !== null };
	};
}
