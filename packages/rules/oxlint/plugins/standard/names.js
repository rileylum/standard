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
 * The names check --complexity gives functions. Each says where its function is in the file, so that a run before a
 * change and one after it can be paired by name; docs/complexity.md has the rules. A name that the code gives a function
 * follows fallow's, which check falls back to. It differs on purpose in three ways: a generator doesn't take the name of
 * the function that returns it, a member has its class or object in front, and a numeric or computed key is as the
 * source has it.
 */

/** What joins the parts of a path. */
const SEPARATOR = " › ";

/** Where the path to a function starts when no function is around it. */
const MODULE = "<module>";

/** How many characters of a call's title a name keeps. */
const TITLE_LENGTH = 40;

/**
 * Half of a surrogate pair, as a string's "\ud800" gives. oxlint can't read a message with one, and then drops all that
 * the plugin reports on the file.
 */
const LONE_SURROGATE = /\p{Surrogate}/gu;

/** What an unnamed function is to the node it stands in. For a node that isn't here, a path gives the node's type. */
const ROLES = new Map([
	["ArrayExpression", "array element"],
	["ArrowFunctionExpression", "arrow body"],
	["AssignmentPattern", "default"],
	["ConditionalExpression", "conditional"],
	["ExportDefaultDeclaration", "default export"],
	["LogicalExpression", "logical"],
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
 * A member's key: the text of an identifier or a string, and anything else as the source has it, in brackets when it
 * is computed. An empty string is as the source has it too, so that no name is empty.
 * @param {Member} member
 * @param {Source} source
 * @returns {string}
 */
function keyText({ computed, key }, source) {
	if (computed) {
		return `[${source(key)}]`;
	}
	return key.type === "Identifier" ? key.name : stringOf(key) || source(key);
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
 * What a call calls, as a path has it: `a.b.c` in full, and only the end of anything else, such as `.map` or `f()`.
 * @param {Node} callee
 * @returns {string}
 */
function calleeText(callee) {
	const inner = unwrap(callee);
	const chain = chainText(inner);
	if (chain !== null) {
		return chain;
	}
	switch (inner.type) {
		case "MemberExpression":
			return propertyText(inner);
		case "CallExpression":
			return `${calleeText(inner.callee)}()`;
		default:
			return `<${inner.type}>`;
	}
}

/**
 * `it.effect("adds two numbers")`: the name of a function passed to a call whose first argument is a string, which
 * test frameworks take the title from. Null when there is no such call, or it calls nothing with a name.
 * @param {FunctionNode} node
 * @returns {string | null}
 */
function titledName(node) {
	const call = holderOf(node);
	if (call.type !== "CallExpression") {
		return null;
	}
	const callee = unwrap(call.callee);
	const property = callee.type === "MemberExpression" && !callee.computed ? callee.property.name : null;
	const name = chainText(callee) ?? property;
	const title = stringOf(call.arguments[0]);
	return name === null || title === null ? null : `${name}("${shortTitle(title)}")`;
}

/**
 * A title as fallow has it in a name: cut when it is long, with a space for each backtick and a `\` before each quote.
 * @param {string} title
 * @returns {string}
 */
function shortTitle(title) {
	const characters = Array.from(title);
	const text = characters.length > TITLE_LENGTH
		? `${characters.slice(0, TITLE_LENGTH).join("").trimEnd()}...`
		: title;
	return text.replaceAll("`", " ").replaceAll('"', String.raw`\"`);
}

/**
 * The member that a function is the value of, if any. A function deeper in a member's value, such as a callback in a
 * field's, isn't the member.
 * @param {FunctionNode} node
 * @returns {Member | null}
 */
function memberOf(node) {
	const { parent } = node;
	switch (parent.type) {
		case "AccessorProperty":
		case "MethodDefinition":
		case "Property":
		case "PropertyDefinition":
			return parent.value === node ? parent : null;
		default:
			return null;
	}
}

/**
 * The name of what a class or an object is the value of: a variable, what it is assigned to, a key or the default
 * export. Null when it is anywhere else.
 * @param {Node} container
 * @param {Source} source
 * @returns {string | null}
 */
function assignedName(container, source) {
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
 * The name of the class or object that a member is in.
 * @param {Member} member
 * @param {Source} source
 * @returns {string}
 */
function containerName({ parent }, source) {
	// A member's parent is its object, or the body of its class.
	const container = parent.type === "ClassBody" ? parent.parent : parent;
	return container.type === "ClassDeclaration" || container.type === "ClassExpression"
		? (container.id?.name ?? assignedName(container, source) ?? "<class>")
		: (assignedName(container, source) ?? "<object>");
}

/**
 * Whether a member's key is known without running the code. fallow names a function after such a key only.
 * @param {Member} member
 * @returns {boolean}
 */
function hasFixedKey({ computed, key }) {
	return !computed || key.type === "Literal" || stringOf(key) !== null;
}

/**
 * @param {Node} node
 * @returns {boolean}
 */
function isFunction({ type }) {
	return type === "ArrowFunctionExpression" || type === "FunctionExpression";
}

/**
 * `Effect.map callback`: a function passed to a call, with which argument it is (`#2`) when the call takes more than
 * one function.
 * @param {FunctionNode} node
 * @param {Call} call
 * @returns {string}
 */
function callbackText(node, call) {
	const values = call.arguments.map(unwrap);
	const position = values.filter(isFunction).length > 1 ? ` #${values.indexOf(node) + 1}` : "";
	return `${call.type === "NewExpression" ? "new " : ""}${calleeText(call.callee)} callback${position}`;
}

/**
 * What an unnamed function is where it stands: the last part of its path.
 * @param {FunctionNode} node
 * @returns {string}
 */
function partOf(node) {
	const holder = holderOf(node);
	switch (holder.type) {
		case "CallExpression":
		case "NewExpression":
			return unwrap(holder.callee) === node ? "iife" : callbackText(node, holder);
		case "AssignmentExpression":
			return `${chainText(holder.left) ?? "<target>"} =`;
		default:
			return ROLES.get(holder.type) ?? holder.type;
	}
}

/**
 * Names the functions of the files a rule walks. The rule visits `visitor`'s nodes, and calls `enter` with each
 * function as it enters it, which gives the function's name.
 * @param {import("@oxlint/plugins").Context} context
 */
export function functionNames(context) {
	/** @type {Source} */
	const source = (node) => context.sourceCode.getText(node);

	/**
	 * The name of each function entered so far, by its node.
	 * @type {WeakMap<object, string>}
	 */
	const names = new WeakMap();

	/**
	 * The variable or the key whose value is being walked. The first function entered there takes its name, unless the
	 * function has one.
	 * @type {string | null}
	 */
	let pending = null;
	const clear = () => {
		pending = null;
	};
	/** @param {Member} member */
	const takeKey = (member) => {
		pending = hasFixedKey(member) ? keyText(member, source) : null;
	};

	/** @param {FunctionNode} node */
	const ownName = (node) =>
		node.id?.name ?? pending ?? (node.parent.type === "ExportDefaultDeclaration" ? "default" : titledName(node));

	/** @param {FunctionNode} node */
	const pathTo = (node) => {
		const enclosing = context.sourceCode.getAncestors(node).map((ancestor) => names.get(ancestor));
		return `${enclosing.findLast((name) => name !== undefined) ?? MODULE}${SEPARATOR}${partOf(node)}`;
	};

	/** @param {FunctionNode} node */
	const nameOf = (node) => {
		const member = memberOf(node);
		return member === null
			? (ownName(node) ?? pathTo(node))
			: `${containerName(member, source)}.${node.id?.name ?? keyText(member, source)}`;
	};

	/** @type {import("@oxlint/plugins").Visitor} */
	const visitor = {
		// A file whose walk an error stopped can leave a name behind.
		Program: clear,
		VariableDeclarator(node) {
			pending = chainText(node.id);
		},
		"VariableDeclarator:exit": clear,
		Property(node) {
			// A pattern's properties aren't members of an object, so they leave the name as it is.
			if (node.parent.type === "ObjectExpression") {
				takeKey(node);
			}
		},
		"Property:exit"(node) {
			if (node.parent.type === "ObjectExpression") {
				clear();
			}
		},
		AccessorProperty: takeKey,
		"AccessorProperty:exit": clear,
		MethodDefinition: takeKey,
		"MethodDefinition:exit": clear,
		PropertyDefinition: takeKey,
		"PropertyDefinition:exit": clear,
	};

	return {
		visitor,
		/**
		 * @param {FunctionNode} node
		 * @returns {string}
		 */
		enter(node) {
			const name = nameOf(node).replaceAll(LONE_SURROGATE, "\uFFFD");
			clear();
			names.set(node, name);
			return name;
		},
	};
}
