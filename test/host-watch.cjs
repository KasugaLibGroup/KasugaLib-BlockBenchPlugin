/* Real web-host debugging. Dependencies live outside the plugin: see README. */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const vm = require("node:vm");
const { spawn, execFileSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const pluginFile = path.join(root, "kasuga_model_components.js");
const pluginId = "kasuga_model_components";
const output = path.resolve(process.env.KASUGA_HOST_OUTPUT || path.join(root, "build/reports/host-watch"));
const url = process.env.BLOCKBENCH_URL || "http://127.0.0.1:8794/";
const modelFile = path.resolve(process.env.KASUGA_HOST_MODEL || path.join(root, "examples/ik-six-hinge.bbmodel"));
const once = process.argv.includes("--once");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hash = (content) => crypto.createHash("sha256").update(content).digest("hex");
const children = new Set();
const logs = [], pageErrors = [], consoleErrors = [];
let browser, page, watcher, debounce, temporary, stopping = false, stopWatch;
let queue = Promise.resolve(), generation = 0, lastHash, baselineCount, navigationCount = 0;
const sessionId = crypto.randomUUID();

fs.mkdirSync(output, { recursive: true });
function log(type, message) {
  const line = `${new Date().toISOString()} [${type}] ${message}`;
  logs.push(line);
  fs.appendFileSync(path.join(output, "session-console.log"), line + "\n");
  console.log(line);
}
function spawnOwned(command, args, cwd) {
  const child = spawn(command, args, {
    cwd, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"],
    // Web builds do not need the Electron binary; other install scripts still run.
    env: { ...process.env, ELECTRON_SKIP_BINARY_DOWNLOAD: "1" },
  });
  children.add(child);
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (data) => fs.appendFileSync(path.join(output, "host.log"), data));
  child.on("error", (error) => log("host-error", error.message));
  return child;
}
function killOwned(child, signal) {
  if (!child.pid) return;
  try {
    if (process.platform === "win32")
      execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
    else process.kill(-child.pid, signal);
  } catch (error) { if (error.code !== "ESRCH") log("cleanup-error", error.message); }
}
function groupAlive(child) {
  if (!child.pid) return false;
  if (process.platform === "win32") return child.exitCode === null && child.signalCode === null;
  try { process.kill(-child.pid, 0); return true; } catch (error) { return error.code !== "ESRCH"; }
}
async function run(command, args, cwd) {
  log("host-command", `${command} ${args.join(" ")} (cwd=${cwd})`);
  const child = spawnOwned(command, args, cwd);
  await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => code === 0 ? resolve() :
      reject(Error(`${command} exited ${code ?? signal}; see ${path.join(output, "host.log")}`)));
  });
  if (stopping) throw Error("Interrupted during host preparation");
}
async function reachable() {
  try { return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok; }
  catch { return false; }
}
function findSource() {
  if (process.env.BLOCKBENCH_SOURCE) {
    const source = path.resolve(process.env.BLOCKBENCH_SOURCE);
    if (!fs.existsSync(path.join(source, "build.js"))) throw Error(`BLOCKBENCH_SOURCE has no build.js: ${source}`);
    return source;
  }
  const starts = [root];
  try { starts.push(path.dirname(execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: root, encoding: "utf8" }).trim())); }
  catch {}
  for (let start of starts) {
    while (true) {
      const source = path.join(start, "srcRef/Blockbench");
      if (fs.existsSync(path.join(source, "build.js"))) return source;
      const parent = path.dirname(start);
      if (parent === start) break;
      start = parent;
    }
  }
}
async function prepareHost() {
  if (await reachable()) {
    log("host", `Reusing ${url}; its process will be left running`);
    return { url, owned: false };
  }
  const parsed = new URL(url);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) || parsed.protocol !== "http:")
    throw Error(`No reachable host at ${url}; only local HTTP hosts can be started automatically`);
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), "kasuga-host-watch-"));
  const copy = path.join(temporary, "Blockbench"), source = findSource();
  if (source) {
    log("host", `Copying read-only ${source} to ${copy}`);
    fs.cpSync(source, copy, { recursive: true, filter: (entry) =>
      !["node_modules", ".git", "dist", "dist-electron"].includes(path.basename(entry)) });
  } else {
    await run("git", ["clone", "--depth", "1", "https://github.com/JannisX11/blockbench.git", copy], temporary);
  }
  await run(process.platform === "win32" ? "npm.cmd" : "npm", ["install", "--no-audit", "--no-fund"], copy);
  const args = ["run", "serve", "--", "--port", parsed.port || "80", "--host", parsed.hostname.replace(/[[\]]/g, "")];
  log("host-command", `npm ${args.join(" ")} (cwd=${copy})`);
  const child = spawnOwned(process.platform === "win32" ? "npm.cmd" : "npm", args, copy);
  const deadline = Date.now() + 120000;
  while (!stopping && Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) throw Error(`Blockbench serve exited; see ${path.join(output, "host.log")}`);
    if (await reachable()) return { url, owned: true, source: source || "official Git clone", temporary: copy, pid: child.pid };
    await sleep(300);
  }
  throw Error(`Blockbench did not become ready at ${url}; see ${path.join(output, "host.log")}`);
}

async function readState() {
  return page.evaluate((id) => {
    const api = window.KasugaModelComponents, panel = Interface.Panels.kasuga_components;
    const groups = typeof Group === "undefined" ? [] : Group.all;
    const roles = groups.filter((g) => g.kasuga_bone?.ik_role).map((g) => ({ name: g.name, uuid: g.uuid, role: g.kasuga_bone.ik_role }));
    const legacy = groups.filter((g) => g.kasuga_components?.ik).map((g) => ({ name: g.name, uuid: g.uuid }));
    const legacyIds = new Set(legacy.map((g) => g.uuid));
    for (const g of groups) {
      const ik = g.kasuga_components?.ik;
      if (!ik) continue;
      if (ik.target) legacyIds.add(ik.target);
      for (const link of ik.links || []) legacyIds.add(link.bone);
    }
    return {
      blockbenchVersion: Blockbench.version, documentSessionId: window.__kasugaHostWatchDocument,
      documentTimeOrigin: performance.timeOrigin, projectName: typeof Project !== "undefined" ? Project?.name : null,
      projectCount: ModelProject.all.length, groupCount: groups.length,
      ikGroupCount: groups.filter((g) => g.kasuga_bone?.ik_role || legacyIds.has(g.uuid)).length,
      roles, roleList: roles.map((g) => g.role), legacyIK: legacy,
      panel: { exists: !!panel, connected: !!panel?.node?.isConnected, visible: !!panel?.isVisible(),
        folded: panel?.folded ?? null, title: panel?.name ?? null,
        domCount: document.querySelectorAll("#panel_kasuga_components").length,
        text: panel?.node?.innerText ?? null },
      mode: Modes.id, apiPresent: !!api, pluginsAllLength: Plugins.all.length,
      pluginInstances: Plugins.all.filter((p) => p.id === id).length,
      registered: !!Plugins.registered[id],
      registeredMatchesInstance: Plugins.all.includes(Plugins.registered[id]),
      hostReloadable: Plugins.registered[id]?.isReloadable() ?? null,
    };
  }, pluginId);
}
async function reload(content, initial) {
  // Reject partial/syntactically invalid saves before discarding the working plugin.
  new vm.Script(content, { filename: pluginFile });
  return page.evaluate(async ({ content, initial, model, modelPath, id }) => {
    let current = model;
    const old = Plugins.registered[id];
    if (!initial && Project) current = Codecs.project.compile({ raw: true });
    const countBefore = Plugins.all.length;
    if (old) {
      old.unload();
      for (let index = Plugins.all.length - 1; index >= 0; index--)
        if (Plugins.all[index] === old || Plugins.all[index].id === id) Plugins.all.splice(index, 1);
      delete Plugins.registered[id];
      console.log(`[host-watch] unload panelGone=${!Interface.Panels.kasuga_components} apiGone=${!window.KasugaModelComponents} pluginsAll=${countBefore}->${Plugins.all.length}`);
    }
    // Reopen the captured current project after registration; never navigate the page.
    if (Project) await Project.close(true);
    const plugin = new Plugin();
    await plugin.loadFromFile({ path: "kasuga_model_components.js", name: "kasuga_model_components.js", content }, true);
    if (!window.KasugaModelComponents || Plugins.registered[id] !== plugin) throw Error("Plugin injection did not register its API");
    Codecs.project.load(current, { path: modelPath, name: modelPath.split(/[\/]/).pop() });
    const selected = Group.all.find((g) => g.kasuga_bone?.ik_role === "j6") ||
      Group.all.find((g) => g.kasuga_components?.ik) || Group.all[0];
    selected?.select();
    KasugaModelComponents.enterConfigMode("ik");
    const panel = KasugaModelComponents.configPanel;
    panel.fold(false);
    panel.update();
    Canvas.updateAll();
    console.log(`[host-watch] inject title=${panel.name} pluginsAll=${Plugins.all.length} panelCount=${document.querySelectorAll("#panel_kasuga_components").length} project=${Project.name}`);
    return { countBefore, countAfter: Plugins.all.length };
  }, { content, initial, model: JSON.parse(fs.readFileSync(modelFile, "utf8")), modelPath: modelFile, id: pluginId });
}
async function captureCycle(content, initial, host) {
  const index = generation++, start = initial ? 0 : logs.length, errorStart = initial ? 0 : pageErrors.length, consoleStart = initial ? 0 : consoleErrors.length;
  const folder = path.join(output, `${String(index).padStart(3, "0")}-${initial ? "initial" : "reload"}`);
  fs.mkdirSync(folder, { recursive: true });
  for (const file of ["state.json", "console.log", "screenshot.png"]) fs.rmSync(path.join(folder, file), { force: true });
  const exceptions = [];
  let counts, state = {};
  log("cycle", `BEGIN generation=${index} sha256=${hash(content)} session=${sessionId}`);
  try {
    counts = await reload(content, initial);
    await page.waitForFunction(() => Interface.Panels.kasuga_components?.node?.isConnected && !!Project);
    await sleep(Number(process.env.KASUGA_HOST_SETTLE_MS || 350));
    await page.evaluate(() => Preview.selected?.render());
  } catch (error) { exceptions.push(error.stack || error.message); log("reload-error", error.stack || error.message); }
  try { state = await readState(); } catch (error) { exceptions.push(error.message); }
  if (initial && state.pluginsAllLength !== undefined) baselineCount = state.pluginsAllLength;
  const anomalies = [];
  if (!state.panel?.exists || !state.panel?.connected || !state.panel?.visible) anomalies.push("Component panel missing or hidden");
  if (state.panel?.domCount !== 1) anomalies.push("Expected exactly one component panel");
  if (state.pluginInstances !== 1 || !state.registeredMatchesInstance) anomalies.push("Plugin registration is missing or duplicated");
  if (state.pluginsAllLength !== baselineCount) anomalies.push("Plugins.all length changed from initial baseline");
  if (state.documentSessionId !== sessionId || navigationCount !== 1) anomalies.push("Host page restarted or navigated");
  if (state.projectCount !== 1) anomalies.push("Expected exactly one open project");
  try { await page.screenshot({ path: path.join(folder, "screenshot.png") }); }
  catch (error) { exceptions.push(error.message); }
  const report = { generation: index, timestamp: new Date().toISOString(), sessionId, pluginSha256: hash(content),
    navigationCount, host, modelFile, counts, baselinePluginsAllLength: baselineCount,
    ...state, pageErrors: pageErrors.slice(errorStart), consoleErrors: consoleErrors.slice(consoleStart), exceptions, anomalies };
  report.ok = !exceptions.length && !anomalies.length && !report.pageErrors.length;
  log("cycle", `END generation=${index} ok=${report.ok} title=${state.panel?.title} pluginsAll=${state.pluginsAllLength} panelCount=${state.panel?.domCount} roles=${state.roleList?.join(",")} navigationCount=${navigationCount} evidence=${folder}`);
  fs.writeFileSync(path.join(folder, "state.json"), JSON.stringify(report, null, 2) + "\n");
  fs.writeFileSync(path.join(folder, "console.log"), logs.slice(start).join("\n") + "\n");
  // Stable paths for agents, immutable numbered directories for comparisons.
  for (const file of ["console.log", "screenshot.png", "state.json"]) {
    if (fs.existsSync(path.join(folder, file))) {
      fs.copyFileSync(path.join(folder, file), path.join(output, file + ".tmp"));
      fs.renameSync(path.join(output, file + ".tmp"), path.join(output, file));
    } else fs.rmSync(path.join(output, file), { force: true });
  }
  // Track attempted content too: restoring the last good source after a syntax
  // error must produce a fresh successful report instead of leaving stale errors.
  lastHash = hash(content);
  return report;
}
async function cleanup() {
  watcher?.close();
  clearTimeout(debounce);
  await queue.catch(() => {});
  if (browser) await browser.close().catch((error) => log("cleanup-error", error.message));
  for (const child of children) killOwned(child, "SIGTERM");
  const deadline = Date.now() + 5000;
  while ([...children].some(groupAlive) && Date.now() < deadline) await sleep(100);
  for (const child of children) if (groupAlive(child)) killOwned(child, "SIGKILL");
  for (let i = 0; i < 20 && [...children].some(groupAlive); i++) await sleep(100);
  if ([...children].some(groupAlive)) { log("cleanup-error", "Owned host process group is still alive"); process.exitCode = 1; }
  else if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
  log("cleanup", `browserClosed=${!browser?.isConnected()} ownedHostGroupsAlive=${[...children].filter(groupAlive).length}`);
}
async function main() {
  if (process.argv.some((arg, index) => index > 1 && arg !== "--once")) throw Error("Usage: node test/host-watch.cjs [--once]");
  let chromium;
  try { ({ chromium } = require("playwright")); }
  catch { throw Error("Playwright is missing: npm install --prefix ~/tools/pw playwright; run with NODE_PATH=$HOME/tools/pw/node_modules"); }
  const executablePath = process.env.CHROME_PATH || (process.platform === "darwin" ?
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : undefined);
  if (executablePath && !fs.existsSync(executablePath)) throw Error(`Chrome not found: set CHROME_PATH to an executable (${executablePath})`);
  fs.readFileSync(modelFile);
  const host = await prepareHost();
  if (stopping) return;
  browser = await chromium.launch({ executablePath, headless: process.env.HEADED !== "1",
    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
    args: [process.platform === "darwin" ? "--use-angle=metal" : "--use-angle=swiftshader", "--no-sandbox"] });
  browser.on("disconnected", () => {
    log("browser", `disconnected stopping=${stopping}`);
    if (!stopping && !once) {
      process.exitCode = 1;
      stopping = true;
      stopWatch?.();
    }
  });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on("close", () => log("page", `closed stopping=${stopping}`));
  page.on("crash", () => log("page", "crashed"));
  page.setDefaultTimeout(30000);
  page.on("console", (message) => {
    log(`console:${message.type()}`, message.text());
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => { pageErrors.push(error.stack || error.message); log("pageerror", error.stack || error.message); });
  page.on("dialog", (dialog) => { log("dialog", `${dialog.type()} ${dialog.message()}`); dialog.accept().catch((error) => log("dialog-error", error.message)); });
  // Blockbench changes its URL fragment when opening a project. Count document
  // requests, rather than framenavigated events which also include those changes.
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigationCount++;
  });
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForFunction(() => typeof Codecs !== "undefined" && typeof Plugin !== "undefined");
  await page.evaluate(async (id) => {
    if (Plugins.loading_promise) await Plugins.loading_promise;
    window.__kasugaHostWatchDocument = id;
  }, sessionId);
  const initial = await captureCycle(fs.readFileSync(pluginFile, "utf8"), true, host);
  if (once) { if (!initial.ok) process.exitCode = 1; return; }
  const stopped = new Promise((resolve) => { stopWatch = resolve; if (stopping) resolve(); });
  watcher = fs.watch(path.dirname(pluginFile), (_event, filename) => {
    if (stopping || (filename && filename.toString() !== path.basename(pluginFile))) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      queue = queue.then(async () => {
        if (stopping) return;
        let content;
        try { content = fs.readFileSync(pluginFile, "utf8"); }
        catch (error) { log("watch-error", error.message); return; }
        if (hash(content) !== lastHash) await captureCycle(content, false, host);
      }).catch((error) => log("watch-error", error.stack || error.message));
    }, 300);
  });
  log("watch", `READY watching ${pluginFile}; Ctrl+C closes the browser and the owned host`);
  await stopped;
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {
  stopping = true;
  log("stop", signal);
  watcher?.close();
  clearTimeout(debounce);
  stopWatch?.();
  if (!stopWatch) for (const child of children) killOwned(child, "SIGTERM");
});
main().catch((error) => { log("fatal", error.stack || error.message); process.exitCode = 1; }).finally(cleanup);
