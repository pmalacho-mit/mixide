// Runs extension.js against a minimal fake `vscode` module and the real examples/*.ts files,
// to check its logic (which lines get test items and lenses, what a run announces) without
// an editor. It says nothing about whether the editor draws them: that needs the author.
//   node spikes/editor/testing-probe/mock-run.cjs
const Module = require("node:module");
const { readFileSync, readdirSync } = require("node:fs");
const { join, resolve, relative } = require("node:path");

const root = resolve(__dirname, "../../..");
const messages = [];
const collection = () => {
  const map = new Map();
  return {
    get: (id) => map.get(id),
    add: (item) => map.set(item.id, item),
    replace: (items) => (map.clear(), items.forEach((i) => map.set(i.id, i))),
    forEach: (fn) => map.forEach((item) => fn(item)),
    get size() { return map.size; },
  };
};
let profile, codeLensProvider, playCommand;
const controller = {
  items: collection(),
  createTestItem: (id, label, uri) => ({ id, label, uri, range: undefined, children: collection() }),
  createRunProfile: (label, kind, handler) => (profile = { label, handler }),
  createTestRun: () => ({ started() {}, passed() {}, end() {} }),
  dispose() {},
};
const fake = {
  version: "fake",
  env: { appName: "fake", uiKind: 2, remoteName: undefined },
  UIKind: { Desktop: 1, Web: 2 },
  TestRunProfileKind: { Run: 1 },
  CodeLens: class { constructor(range, command) { Object.assign(this, { range, command }); } },
  window: {
    createOutputChannel: () => ({ info: (m) => messages.push(`log: ${m}`), dispose() {} }),
    showInformationMessage: (m) => messages.push(`info message: ${m}`),
  },
  tests: { createTestController: () => controller },
  workspace: {
    textDocuments: [],
    onDidOpenTextDocument: () => ({ dispose() {} }),
    onDidChangeTextDocument: () => ({ dispose() {} }),
    asRelativePath: (uri) => relative(root, uri.path),
  },
  commands: { registerCommand: (id, fn) => (playCommand = fn) },
  languages: { registerCodeLensProvider: (selector, provider) => (codeLensProvider = provider) },
};
const document = (path) => {
  const lines = readFileSync(path, "utf8").split("\n");
  return {
    uri: { scheme: "file", path, toString: () => `file://${path}` },
    languageId: "typescript",
    lineCount: lines.length,
    lineAt: (line) => ({ text: lines[line], range: { start: { line, character: 0 }, end: { line, character: lines[line].length } } }),
  };
};
const examples = readdirSync(join(root, "examples")).filter((f) => f.endsWith(".ts")).map((f) => document(join(root, "examples", f)));
fake.workspace.textDocuments = [...examples, document(join(root, "packages/core/src/api.ts"))];

const load = Module._load;
Module._load = function (request, ...rest) { return request === "vscode" ? fake : load.call(this, request, ...rest); };
require("./extension.js").activate({ subscriptions: [] });

profile.handler({ include: undefined }, {});
for (const doc of fake.workspace.textDocuments) {
  for (const lens of codeLensProvider.provideCodeLenses(doc)) {
    messages.push(`lens: ${relative(root, doc.uri.path)}:${lens.range.start.line + 1} "${lens.command.title}"`);
  }
}
const first = codeLensProvider.provideCodeLenses(examples[0])[0];
playCommand(...first.command.arguments);
console.log(messages.join("\n"));
