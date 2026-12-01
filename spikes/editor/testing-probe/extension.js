// @ts-check
// Spike 6 probe, not MixIDE. For every open .ts file under examples/, adds one test item per
// `export const` / `export default` line (so the editor can draw a gutter play button there),
// and a "▶ Play (probe)" CodeLens on the same lines. Running either only shows a message.
// Activity is logged to the "MixIDE testing probe" output channel, which the server also
// writes under ~/.local/state/VSCodium/<session>/exthost*/mixide-spike.mixide-testing-probe/.
const vscode = require("vscode");

const EXPORT_LINE = /^\s*export\s+(?:const\s+([A-Za-z_$][\w$]*)|(default)\b)/;

/** @param {vscode.TextDocument} doc */
function isExample(doc) {
  return doc.uri.scheme === "file" && doc.languageId === "typescript" && /\/examples\/.+\.ts$/.test(doc.uri.path);
}

/** @param {vscode.TextDocument} doc */
function exportsIn(doc) {
  const found = [];
  for (let line = 0; line < doc.lineCount; line++) {
    const match = EXPORT_LINE.exec(doc.lineAt(line).text);
    if (match) found.push({ name: match[1] ?? "default", line, range: doc.lineAt(line).range });
  }
  return found;
}

/** @param {vscode.ExtensionContext} context */
function activate(context) {
  const log = vscode.window.createOutputChannel("MixIDE testing probe", { log: true });
  log.info(`activated: editor ${vscode.env.appName} ${vscode.version}, ui ${vscode.env.uiKind === vscode.UIKind.Web ? "web" : "desktop"}, remote ${vscode.env.remoteName ?? "none"}`);

  const controller = vscode.tests.createTestController("mixideTestingProbe", "MixIDE testing probe");
  context.subscriptions.push(log, controller);

  /** @param {vscode.TextDocument} doc */
  function refresh(doc) {
    if (!isExample(doc)) return;
    const fileId = doc.uri.toString();
    const fileItem = controller.items.get(fileId) ?? controller.createTestItem(fileId, vscode.workspace.asRelativePath(doc.uri), doc.uri);
    controller.items.add(fileItem);
    const children = exportsIn(doc).map((e) => {
      const item = controller.createTestItem(`${fileId}#${e.name}`, e.name === "default" ? "export default" : e.name, doc.uri);
      item.range = e.range;
      return item;
    });
    fileItem.children.replace(children);
    log.info(`${fileItem.label}: ${children.length} test item(s) on line(s) ${children.map((c) => (c.range?.start.line ?? -1) + 1).join(", ")}`);
  }

  vscode.workspace.textDocuments.forEach(refresh);
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument(refresh),
    vscode.workspace.onDidChangeTextDocument((e) => refresh(e.document)),
  );

  /** @param {vscode.TestItem} item @param {vscode.TestItem[]} into */
  function leaves(item, into) {
    if (item.children.size === 0) into.push(item);
    else item.children.forEach((child) => leaves(child, into));
    return into;
  }

  /** @param {string} via @param {string} label @param {vscode.Uri | undefined} uri @param {number} line */
  function announce(via, label, uri, line) {
    const where = uri ? `${vscode.workspace.asRelativePath(uri)}:${line + 1}` : "?";
    log.info(`play via ${via}: ${label} (${where})`);
    vscode.window.showInformationMessage(`MixIDE probe (${via}): would play ${label} at ${where}`);
  }

  controller.createRunProfile(
    "Play (probe)",
    vscode.TestRunProfileKind.Run,
    (request) => {
      const run = controller.createTestRun(request);
      /** @type {vscode.TestItem[]} */
      const roots = [];
      if (request.include) roots.push(...request.include);
      else controller.items.forEach((item) => roots.push(item));
      for (const item of roots.flatMap((root) => leaves(root, []))) {
        run.started(item);
        announce("gutter", item.label, item.uri, item.range?.start.line ?? 0);
        run.passed(item);
      }
      run.end();
    },
    true,
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("mixideProbe.play", (/** @type {vscode.Uri} */ uri, /** @type {string} */ name, /** @type {number} */ line) =>
      announce("CodeLens", name === "default" ? "export default" : name, uri, line),
    ),
    vscode.languages.registerCodeLensProvider(
      { language: "typescript", scheme: "file", pattern: "**/examples/**/*.ts" },
      {
        provideCodeLenses: (doc) =>
          isExample(doc)
            ? exportsIn(doc).map(
                (e) => new vscode.CodeLens(e.range, { title: "▶ Play (probe)", command: "mixideProbe.play", arguments: [doc.uri, e.name, e.line] }),
              )
            : [],
      },
    ),
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
