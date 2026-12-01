# Spike 6: editor facts

Date: 2026-12-01. Measured inside the desolate workspace (arm64 VM) by an agent running in the editor's own Claude Code extension, while the author was away from the browser tab. The agent did not reload, restart or uninstall anything. Probe code is in `spikes/editor/`.

## Answers

| Question | Answer | Who verified |
| --- | --- | --- |
| Editor server | VSCodium server 1.116.02821, commit `221e0a382c0be3a673a4e4cab0601344a0b3de3a` (2026-04-15), installed at `/opt/desolate/editor`, extensions in `/desolate/editor-data/extensions` | agent |
| Extension host runtime | `/opt/desolate/editor/node`, **Node 22.21.1** (not the workspace's Node 24) | agent |
| TypeScript the editor uses | Built-in TypeScript **6.0.2** (`/opt/desolate/editor/extensions/node_modules/typescript`). The repo pins 5.9.3 | agent |
| Workspace TypeScript selectable | Yes, the extension offers `node_modules/typescript/lib` (5.9.3) as "Use Workspace Version". It is **not** in use and the prompt to switch is off by default | agent (from the extension's code), author to click |
| Typed import via `x.d.mp3.ts` | Works in the editor: exactly the deliberate error, no "cannot find module" | agent (editor diagnostics) |
| Hover text from the doc comment | tsserver returns `**demo.mp3** — 128 BPM · A#m (3A) · 3:23` on the imported identifier, **not** on the module string | agent (protocol); author to look |
| Remote CLI | `codium` on `PATH` (`/opt/desolate/editor/bin/remote-cli/codium`). Works, but every call waits on the browser tab: 92 s to 208 s here | agent |
| Locally built VSIX installs | Yes, via `codium --install-extension <file.vsix>` | agent |
| VSIX activates without reload | Yes: activated in the running extension host at 07:20:59, two minutes after the install, with no reload and no activation error | agent (extension host log) |
| Survives a workspace restart | Likely: `/desolate/editor-data` is a bind mount from the VM disk, outside the container | author |
| Testing API gutter buttons and CodeLens appear | Logic checked offline; appearance not checked | author |

## 1. Which editor and which TypeScript

```
ps -eo pid,ppid,user,etime,args --width 400 | grep -iE "codium|vscode|server-main|node"
```

Relevant lines (connection token path and pids trimmed):

```
sh /opt/desolate/editor/bin/codium-server --host 127.0.0.1 --port 31580 --disable-workspace-trust --telemetry-level off
   --accept-server-license-terms --connection-token-file ... --extensions-dir /desolate/editor-data/extensions --server-data-dir /desolate/editor-data
/opt/desolate/editor/node /opt/desolate/editor/out/server-main.js ...
/opt/desolate/editor/node ... /opt/desolate/editor/out/bootstrap-fork --type=extensionHost --transformURIs --useHostProxy=false
/opt/desolate/editor/node --max-old-space-size=3072 /opt/desolate/editor/extensions/node_modules/typescript/lib/tsserver.js --serverMode partialSemantic ...
/opt/desolate/editor/node --max-old-space-size=3072 /opt/desolate/editor/extensions/node_modules/typescript/lib/tsserver.js --useInferredProjectPerProjectRoot ...
```

`~/.vscodium-server`, `~/.vscode-server` and `~/.openvscode-server` do not exist. The server is desolate's own install under `/opt/desolate/editor`. Its `product.json` reads `nameShort: VSCodium`, `serverApplicationName: codium-server`, `version: 1.116.02821`, `commit: 221e0a38…`, `date: 2026-04-15T00:28:13Z`, `quality: stable`, gallery `open-vsx.org`. `codium --version` prints `1.116.02821 / 221e0a38… / arm64`. `/opt/desolate/editor/node --version` prints `v22.21.1`. That is the runtime a MixIDE extension will run in.

TypeScript:

- `node -p "require('/opt/desolate/editor/extensions/node_modules/typescript/package.json').version"` prints `6.0.2`. The bundled copy has `tsserver.js` and `typescript.js` but no `tsc.js`.
- The TypeScript extension's own log (`~/.local/state/VSCodium/20261201T063342/exthost1/vscode.typescript-language-features/TypeScript.log`) says `Using tsserver from: /opt/desolate/editor/extensions/node_modules/typescript/lib/tsserver.js`.
- The workspace has `node_modules/typescript` at 5.9.3. In `typescript-language-features/dist/extension.js`, `localNodeModulesVersions` looks for `<workspace folder>/node_modules/typescript/lib/tsserver.js` and offers it in **TypeScript: Select TypeScript Version…** as "Use Workspace Version". Picking it stores the workspace-state flag `typescript.useWorkspaceTsdk` and writes the setting `js/ts.tsdk.path: "node_modules/typescript/lib"` to **workspace** settings, which would create `.vscode/settings.json` in the repository. Workspace trust is disabled (`--disable-workspace-trust`), so nothing else blocks it. `typescript.enablePromptUseWorkspaceTsdk` / `js/ts.tsdk.promptToUseWorkspaceVersion` default to false and are not set, so nobody is prompted. No `typescript.tsdk` is set in the Machine settings, and there is no `.vscode/` in the repo.

Do the two versions disagree on this repo? `spikes/editor/check-with.mjs` type-checks a tsconfig with any `typescript.js`:

```
node spikes/editor/check-with.mjs /opt/desolate/editor/extensions/node_modules/typescript/lib/typescript.js tsconfig.json
  TypeScript 6.0.2: 7 root files, 0 diagnostics, 1080 ms
node spikes/editor/check-with.mjs node_modules/typescript/lib/typescript.js tsconfig.json
  TypeScript 5.9.3: 7 root files, 0 diagnostics, 985 ms
```

The repo root (`packages`, `examples`, including every `@ts-expect-error` in `checks.ts`) is clean under both, so today the editor and `npm run check` agree. They can drift: TypeScript 6.0 changed several defaults.

Remote CLI. `PATH` contains `/opt/desolate/editor/bin/remote-cli`, whose `codium` script runs `out/server-cli.js` against `VSCODE_IPC_HOOK_CLI`. It works, but it is slow while the browser tab is in the background:

| Command | Wall time | Result |
| --- | --- | --- |
| `codium --list-extensions --show-versions` | 1:32.11 (0.09 s CPU) | correct list, exit 0 |
| `codium -r spikes/editor/typed-import-probe/src/probe.ts` | 0.06 s to return | exit 0; the file actually opened some minutes later |
| `codium --install-extension spikes/editor/testing-probe/mixide-testing-probe.vsix` | 3:27.92 (0.11 s CPU) | installed, exit 0 (below) |
| `/opt/desolate/editor/bin/codium-server --extensions-dir /desolate/editor-data/extensions --server-data-dir /desolate/editor-data --list-extensions --show-versions` | 0.16 | same list, exit 0 |

The reason: the remote CLI's extension commands are forwarded to `_remoteCLI.manageExtensions`, a command implemented by the workbench, which lives in the browser tab on the Mac. A hidden tab is throttled, so each call waits for it. The server binary in CLI mode does not involve the browser. Desolate itself uses it at boot: the 06:33 entries in `remoteCLI.log` are the boot-time installs. A running server picks up such installs ("Extensions added from another source" in `server.log`). For scripts, use the server binary with `--extensions-dir /desolate/editor-data/extensions`. Without that flag it would install into `~/.vscodium-server`, which this server never reads.

The Claude Code extension's log shows the same throttling: from 06:59 on, every file it wrote logged "The editor has not opened … after 10 seconds".

## 2. Typed imports in the editor

Probe: `spikes/editor/typed-import-probe/`.

- `tsconfig.json`: `allowArbitraryExtensions`, `skipLibCheck: false`, nodenext, strict, `include: ["src", "songs"]`.
- `songs/demo.d.mp3.ts`: `/** **demo.mp3** — 128 BPM · A#m (3A) · 3:23 */ declare const track: { …meta: { bpm: 128; key: "A#m"; … } }; export default track;`
- `src/probe.ts`: `import demo from "../songs/demo.mp3"`, then `export const ok: 128 = demo.meta.bpm;` and the deliberate `export const bad: 127 = demo.meta.bpm;`.
- `songs/demo.mp3` (zero bytes) is **both** generated by `setup.sh` **and** ignored by the probe's own `.gitignore` (`songs/*.mp3`). The root rule `/songs/*` only covers the root `songs/`. `git check-ignore -v` confirms the local rule matches.

Command line (workspace TypeScript):

```
./node_modules/.bin/tsc -p spikes/editor/typed-import-probe
  spikes/editor/typed-import-probe/src/probe.ts(6,14): error TS2322: Type '128' is not assignable to type '127'.
```

The editor's own tsserver, driven over its stdio protocol by `spikes/editor/tsserver-probe.mjs`, the way the TypeScript extension drives it:

```
/opt/desolate/editor/node spikes/editor/tsserver-probe.mjs \
  /opt/desolate/editor/extensions/node_modules/typescript/lib/tsserver.js \
  spikes/editor/typed-import-probe/src/probe.ts "demo from" '"../songs/demo.mp3"' "bpm;"
tsserver version: 6.0.2
project: …/spikes/editor/typed-import-probe/tsconfig.json
syntacticDiagnosticsSync: 0
semanticDiagnosticsSync: 1
  6:14 TS2322 error: Type '128' is not assignable to type '127'.
suggestionDiagnosticsSync: 0
quickinfo "demo from" at 3:8:      (alias) const demo: { readonly path: "songs/demo.mp3"; readonly meta: { readonly bpm: 128; … } }
                                   doc: **demo.mp3** — 128 BPM · A#m (3A) · 3:23
quickinfo ""../songs/demo.mp3"":   module "../songs/demo.mp3"        doc: (none)
quickinfo "bpm;" at 5:34:          (property) bpm: 128               doc: (none)
elapsed: 686 ms
```

5.9.3's tsserver gives the same diagnostics and doc text in 542 ms. Hovering `demo` where it is used (`demo.meta.bpm`) also shows the doc. Hovering `meta` or `bpm` does not.

In the editor itself: after `codium -r …/probe.ts` reached the tab, the Claude Code extension's diagnostics tool (`getDiagnostics` on `probe.ts`, all severities) returned exactly one entry:

```
{"message":"Type '128' is not assignable to type '127'.","severity":"Error",
 "range":{"start":{"line":5,"character":13},"end":{"line":5,"character":16}},"source":"ts","code":"2322"}
```

No "cannot find module". Before the open reached the tab, the same call returned an empty list. Empty meant "not checked", not "clean".

Consequence for spec section 10: the hover `128 BPM · A#m (3A) · 3:23` comes for free, but only on the import's **identifier** (and its uses), not on the `"../songs/x.mp3"` string. Showing it on the string would need a hover provider in the extension.

## 3. A locally built VSIX with the Testing API

Probe: `spikes/editor/testing-probe/`, plain JavaScript (`extension.js`, `// @ts-check`), no build step.

- `vscode.tests.createTestController("mixideTestingProbe", …)`: for every open `.ts` file whose path contains `/examples/`, one file item plus one child per line matching `^\s*export\s+(const NAME|default)`, with `range` set to that line. One run profile, "Play (probe)", is the default; it shows an information message `MixIDE probe (gutter): would play <name> at <file>:<line>`.
- A CodeLens `▶ Play (probe)` on the same lines runs command `mixideProbe.play`, which shows `MixIDE probe (CodeLens): would play …`.
- It logs to the output channel "MixIDE testing probe" (a log channel, also written under `~/.local/state/VSCodium/<session>/exthost1/`).
- `package.json`: publisher `mixide-spike`, name `mixide-testing-probe`, version 0.0.1, `engines.vscode: ^1.90.0`, activation `onLanguage:typescript`.

Commands:

```
cd spikes/editor/testing-probe
npm install --no-package-lock          # @types/vscode 1.90.0, @vscode/vsce 4.1.1, typescript 5.9.3; npm 11.21.3
npm run check                          # tsc --checkJs on extension.js: exit 0
node mock-run.cjs                      # runs extension.js against a fake `vscode` and the real examples
npm run package                        # vsce package --allow-missing-repository --skip-license --out mixide-testing-probe.vsix
```

- `mock-run.cjs` found items and lenses at `01-house-set.ts:90`, `02-key-clash.ts:74`, `03-drop-swap.ts:55`, `04-speed-up.ts:70` and `helpers.ts:8,12`, and none in `packages/core/src/api.ts`. That checks the logic, not the editor.
- npm 11's install-script gate skipped `@vscode/vsce-sign`'s postinstall. Packaging does not need it.
- `vsce package` took 1.3 s and produced 3,647 bytes: `extension.js`, `package.json`, manifest. Neither README nor LICENSE is needed with those flags.

Install:

```
codium --install-extension spikes/editor/testing-probe/mixide-testing-probe.vsix
  Installing extensions on pmalacho-mit--mixide-main-editor-bbe921.localhost:31581...
  Extension 'mixide-testing-probe.vsix' was successfully installed.
  exit 0, 3:27.92 wall (started 07:16:31Z)
```

- `server.log` / `remoteagent.log` show the server doing the install at 07:18:59, in 82 ms, into `/desolate/editor-data/extensions/mixide-spike.mixide-testing-probe-0.0.1`.
- `extensions.json` records it as `source: "vsix", pinned: true, isMachineScoped: true`.
- `/opt/desolate/editor/bin/codium-server --extensions-dir … --list-extensions` lists `mixide-spike.mixide-testing-probe@0.0.1`.
- At 07:20:35 the extension host had not yet activated it. At 07:20:59 `remoteexthost.log` shows `ExtensionService#_doActivateExtension mixide-spike.mixide-testing-probe, startup: false, activationEvent: 'onLanguage:typescript'`, followed by no error. So a VSIX installed from the command line is added to the **running** extension host **without a reload**, once the workbench (in the throttled browser tab) gets round to it. That took about 2 minutes here.
- The probe's log channel file had not appeared by 07:22, probably because creating it also goes through the workbench. Whether the test items and lenses are drawn is for the author to see.

Alternative without a terminal: Command Palette → **Extensions: Install from VSIX…**, then pick `spikes/editor/testing-probe/mixide-testing-probe.vsix`. The dialog browses the VM's files in a remote window. Or right-click the `.vsix` in the Explorer → **Install Extension VSIX**. Not tried; it needs a human at the tab.

Restart: `/desolate/editor-data` (extensions, `extensions.json`, settings) is a bind mount from the VM's disk (`findmnt`: ext4 on `/dev/vda1`). The container root is an overlay, so the extension should survive a container restart. Desolate re-installs its own list of extensions at every boot (`extensions.log`). Whether it also removes ones not on its list is not known.

## 4. What is not committed

- `spikes/editor/testing-probe/.gitignore` ignores `node_modules/`, `out/`, `*.vsix` and `package-lock.json`.
- `spikes/editor/typed-import-probe/.gitignore` ignores `songs/*.mp3`.
- `git status --ignored` shows only the `.vsix`, `node_modules` and `demo.mp3` as ignored; everything else under `spikes/editor/` is source.
- `src/probe.ts` contains a deliberate type error. The root `tsconfig.json` includes only `packages` and `examples`, so `npm run check` still passes (exit 0, run at the end of this spike).

## Morning steps for the author

1. Bring the editor tab to the front. Open `spikes/editor/typed-import-probe/src/probe.ts`. **Expect** exactly one red squiggle, on `bad` in line 6, saying `Type '128' is not assignable to type '127'`, and nothing on the import line.
2. Hover `demo` in line 3. **Expect** a type with `bpm: 128` and, below it, **demo.mp3** in bold followed by `— 128 BPM · A#m (3A) · 3:23`. Then hover the string `"../songs/demo.mp3"`: the agent predicts it shows only `module "../songs/demo.mp3"`. Note what you see.
3. Run **TypeScript: Select TypeScript Version…**. **Expect** two items: "Use VSCodium's Version 6.0.2" (selected) and "Use Workspace Version 5.9.3". Do not pick the workspace version unless you want `.vscode/settings.json` created; press Escape.
4. Open the Extensions view. **Expect** "MixIDE testing probe (spike 6)" under Installed and enabled; the logs say it activated without a reload. If it asks for a reload or restart of extensions anyway, note that, then do it. Optional: **View → Output → "MixIDE testing probe"** should list one line per open example file.
5. Open `examples/01-house-set.ts` and go to line 90 (`export default parallel(`). **Expect** a green play triangle in the gutter left of line 90, and a `▶ Play (probe)` CodeLens above it.
6. Click the gutter triangle. **Expect** a notification `MixIDE probe (gutter): would play export default at examples/01-house-set.ts:90`. Click the CodeLens. **Expect** `MixIDE probe (CodeLens): would play …`. Also open `examples/helpers.ts`: buttons on lines 8 and 12.
7. Open the Testing view (flask icon). **Expect** "MixIDE testing probe" with the open example files and their exports.
8. Restart the workspace the way you normally do. Repeat step 4, then step 5. Record whether the extension is still installed and the buttons are back.
9. Write what you saw for steps 1 to 8 under "Author's observations" below, with the date.

When finished, remove the probe extension with **Extensions → MixIDE testing probe → Uninstall**, or `codium --uninstall-extension mixide-spike.mixide-testing-probe`.

## For the summary

- The editor type-checks with TypeScript 6.0.2; `npm run check` uses 5.9.3. They agree on the repo today. Either move the repo to `typescript@6.0.2`, or have the MixIDE extension or docs ask for "Use Workspace Version", so that diagnostics in the editor and on the command line come from the same compiler.
- The extension runs on Node 22.21.1, not Node 24. Anything the extension imports must run there.
- The section 10 hover works without code, but only on the identifier. Hover on the path string needs a provider.
- The remote CLI round-trips through the browser tab: minutes when the tab is in the background. Tooling that installs the MixIDE VSIX should call `/opt/desolate/editor/bin/codium-server --extensions-dir /desolate/editor-data/extensions --install-extension …` instead.

## Author's observations

(to fill in)
