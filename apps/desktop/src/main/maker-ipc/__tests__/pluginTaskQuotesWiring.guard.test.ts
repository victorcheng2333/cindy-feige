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

const declaration = (name: string) => find(source, (node): node is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(node) && node.name?.text === name)[0];

it('keeps the quote flag of a plugin task message only when the host recognises the plugin form', () => {
  const dispatch = find(source, (node): node is ts.PropertyAssignment =>
    ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'dispatch'
    && ts.isArrowFunction(node.initializer) && node.initializer.parameters.length === 10);
  expect(dispatch).toHaveLength(1);
  const text = dispatch[0]!.initializer.getText(source);
  expect(text).toMatch(/const quotesEncoded = options\?\.quotesEncoded === true && isPluginQuotedMessage\(text\);/);
  expect(text).toMatch(/\.\.\.\(quotesEncoded \? \{ quotesEncoded: true \} : \{\}\)/);
  expect(text.indexOf('assertPlugin(pluginId)')).toBeLessThan(text.indexOf('isPluginQuotedMessage'));
});

it('passes the flag through the queued send into the stored message and the agent input', () => {
  const send = declaration('sendToSessionInternal')!.getText(source);
  expect(send).toMatch(/pastedTextRanges: params\.pastedTextRanges,\s*\.\.\.\(params\.quotesEncoded \? \{ quotesEncoded: true \} : \{\}\),/);
  const build = declaration('buildSessionControlInputItem')!.getText(source);
  expect(build).toMatch(/params\.files\?\.length \|\| params\.pastedTextRanges\?\.length \|\| params\.quotesEncoded\s*\?/);
  expect(build.match(/\.\.\.\(params\.quotesEncoded \? \{ quotesEncoded: true \} : \{\}\)/g)).toHaveLength(2);
});

it('keeps the quote flag of a message to an existing task on both the queued and the steered path', () => {
  const send = find(source, (node): node is ts.PropertyAssignment =>
    ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'send'
    && ts.isArrowFunction(node.initializer) && node.initializer.parameters.some(p => p.name.getText(source) === 'validateTarget'));
  expect(send).toHaveLength(1);
  const text = send[0]!.initializer.getText(source);
  expect(text).toMatch(/const quotesEncoded = options\?\.quotesEncoded === true && isPluginQuotedMessage\(text\);/);
  expect(text.match(/\.\.\.\(quotesEncoded \? \{ quotesEncoded: true \} : \{\}\)/g)).toHaveLength(2);
});
