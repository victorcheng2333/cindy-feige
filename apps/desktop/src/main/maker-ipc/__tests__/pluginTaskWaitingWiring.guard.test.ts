import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, it } from 'vitest';

const source = ts.createSourceFile('register.ts', readFileSync(new URL('../register.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);

function find<T extends ts.Node>(root: ts.Node, match: (node: ts.Node) => node is T): T[] {
  const found: T[] = [];
  const visit = (node: ts.Node) => {
    if (match(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

it('reads a plugin run as waiting from pending interactions, which hidden tasks also have', () => {
  const [wiring] = find(source, (node): node is ts.PropertyAssignment =>
    ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'readLiveWaiting');
  expect(wiring).toBeDefined();
  const calls = find(wiring!.initializer, (node): node is ts.CallExpression => ts.isCallExpression(node))
    .map((call) => call.expression.getText(source));
  expect(calls).toContain('hasPendingAgentInteractionForSession');
  expect(wiring!.initializer.getText(source)).not.toMatch(/AgentIsland|isSessionHidden/);
});

it('counts a pending permission of a hidden session and leaves out async questions', () => {
  const [declaration] = find(source, (node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'hasPendingAgentInteractionForSession');
  expect(declaration).toBeDefined();
  expect(declaration!.getText(source)).not.toMatch(/isSessionHidden|AgentIsland/);
  const compiled = ts.transpileModule(declaration!.getText(source), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const resolvers = new Map<string, { sessionId: string; request: { kind: string; delivery?: string } }>();
  const setup = { pendingSnapshots: () => [] as unknown[] };
  const check = new Function('pendingInteractionResolvers', 'ghostSetupInteractionBridge', `${compiled}\nreturn hasPendingAgentInteractionForSession;`)(
    resolvers, setup,
  ) as (sessionId: string) => boolean;
  expect(check('hidden-chat')).toBe(false);
  resolvers.set('q', { sessionId: 'hidden-chat', request: { kind: 'ask_user_question', delivery: 'async' } });
  expect(check('hidden-chat')).toBe(false);
  resolvers.set('p', { sessionId: 'hidden-chat', request: { kind: 'permission' } });
  expect(check('hidden-chat')).toBe(true);
  expect(check('other-task')).toBe(false);
});
