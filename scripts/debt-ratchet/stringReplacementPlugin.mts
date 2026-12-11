import type { RuleTester } from 'oxlint/plugins-dev';

type Rule = Parameters<RuleTester['run']>[1];
type Context = Parameters<NonNullable<Rule['create']>>[0];
type Scope = ReturnType<Context['sourceCode']['getScope']>;
type CallExpression = Parameters<
  NonNullable<ReturnType<NonNullable<Rule['create']>>['CallExpression']>
>[0];
type Argument = CallExpression['arguments'][number];
type Variable = NonNullable<ReturnType<Scope['set']['get']>>;

const REPLACE_METHODS = new Set(['replace', 'replaceAll']);

function methodName(callee: CallExpression['callee']): string | undefined {
  if (callee.type !== 'MemberExpression') {
    return undefined;
  }
  if (callee.computed) {
    return callee.property.type === 'Literal' &&
      typeof callee.property.value === 'string'
      ? callee.property.value
      : undefined;
  }
  return callee.property.type === 'Identifier'
    ? callee.property.name
    : undefined;
}

function isFunctionNode(node: Argument | null | undefined): boolean {
  return (
    node?.type === 'ArrowFunctionExpression' ||
    node?.type === 'FunctionExpression'
  );
}

function isStringRaw(tag: Argument): boolean {
  return (
    tag.type === 'MemberExpression' &&
    !tag.computed &&
    tag.object.type === 'Identifier' &&
    tag.object.name === 'String' &&
    tag.property.type === 'Identifier' &&
    tag.property.name === 'raw'
  );
}

function isLiteralString(node: Argument | null | undefined): boolean {
  if (node?.type === 'Literal') {
    return typeof node.value === 'string';
  }
  if (node?.type === 'TemplateLiteral') {
    return node.expressions.length === 0;
  }
  if (node?.type === 'TaggedTemplateExpression') {
    return isStringRaw(node.tag) && node.quasi.expressions.length === 0;
  }
  return false;
}

function findVariable(scope: Scope | null, name: string): Variable | undefined {
  for (let current = scope; current !== null; current = current.upper) {
    const variable = current.set.get(name);
    if (variable !== undefined) {
      return variable;
    }
  }
  return undefined;
}

function isConstBoundToSafeValue(variable: Variable): boolean {
  if (variable.defs.length !== 1) {
    return false;
  }
  const [definition] = variable.defs;
  if (definition.type === 'FunctionName') {
    return true;
  }
  if (
    definition.type !== 'Variable' ||
    definition.node.type !== 'VariableDeclarator' ||
    definition.parent?.type !== 'VariableDeclaration' ||
    definition.parent.kind !== 'const'
  ) {
    return false;
  }
  const { init } = definition.node;
  return isFunctionNode(init) || isLiteralString(init);
}

function isSafeReplacement(replacement: Argument, context: Context): boolean {
  if (isFunctionNode(replacement) || isLiteralString(replacement)) {
    return true;
  }
  if (replacement.type !== 'Identifier') {
    return false;
  }
  const variable = findVariable(
    context.sourceCode.getScope(replacement),
    replacement.name
  );
  return variable !== undefined && isConstBoundToSafeValue(variable);
}

const requireReplacerFunction: Rule = {
  meta: {
    type: 'problem',
    messages: {
      nonLiteral:
        "A non-literal string replacement turns $$ into $ and expands $&, $1, $` and $'. Pass a function instead: .replace(pattern, () => value).",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const name = methodName(node.callee);
        if (name === undefined || !REPLACE_METHODS.has(name)) {
          return;
        }
        if (node.arguments.length !== 2) {
          return;
        }
        const replacement = node.arguments[1];
        if (isSafeReplacement(replacement, context)) {
          return;
        }
        context.report({ node: replacement, messageId: 'nonLiteral' });
      },
    };
  },
};

export default {
  meta: { name: 'string-replacement' },
  rules: { 'require-replacer-function': requireReplacerFunction },
};
