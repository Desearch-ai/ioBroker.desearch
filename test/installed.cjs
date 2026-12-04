"use strict";

const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { createHash, randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const { createRequire } = require("node:module");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { json: readJson } = require("node:stream/consumers");
const { setTimeout: delay } = require("node:timers/promises");
const { gunzipSync } = require("node:zlib");

const archive = path.resolve(process.argv[2] || "iobroker.desearch-0.1.0.tgz");
const source = path.resolve(__dirname, "..");
const host = fs.mkdtempSync(path.join(os.tmpdir(), "desearch-host-"));
const output = path.resolve(
  process.env.DESEARCH_QA_OUTPUT ||
    fs.mkdtempSync(path.join(os.tmpdir(), "desearch-results-")),
);
const data = path.join(host, "iobroker-data");
const instanceId = "system.adapter.desearch.0";
const query = "Zigbee2MQTT coordinator troubleshooting";
const domain = "zigbee2mqtt.io";
const item = {
  title: "Coordinator guide",
  url: "https://zigbee2mqtt.io/guide/",
};
const key = `qa_${randomBytes(24).toString("hex")}+test`;
const canaryForms = [
  key,
  encodeURIComponent(key),
  Buffer.from(key).toString("base64"),
];
const requestTemplate = {
  query,
  count: 10,
  highlights: false,
  page_text: false,
  summary: false,
};
const requests = [];
const expected = [];
const checks = [];
const fixtureErrors = [];
const firstCommandStates = ["control.search", "info.status"];
const sockets = new Set();
const objectIds = [
  "control",
  "control.search",
  "info",
  "info.connection",
  "info.status",
  "results",
  "results.items",
];
const cliPath = path.join(
  host,
  "node_modules/iobroker.js-controller/iobroker.js",
);
const env = { ...process.env, IOBROKER_DATA_DIR: data };
let objects;
let states;
let fixture;
let controller;
let firstCommandEvents;
let fixtureRequestCount = 0;
const fixtureTlsErrors = [];

function run(command, args, label) {
  const result = spawnSync(command, args, {
    cwd: host,
    env,
    encoding: "utf8",
    timeout: 120000,
  });
  fs.writeFileSync(
    path.join(host, `${label}.log`),
    (result.stdout || "") + (result.stderr || ""),
  );
  assert.ok(result.status === 0, `${label} failed (see private host logs)`);
}

function cli(label, ...args) {
  if (label === "host-setup") {
    run(process.execPath, [cliPath, ...args], label);
  } else {
    run(path.join(host, "iobroker"), args, label);
  }
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

async function until(check, label, limit = 30000) {
  const start = Date.now();
  while (Date.now() - start < limit) {
    if (await check()) {
      return;
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function getAdmin(adminPort, pathname, timeoutMs) {
  return new Promise((resolve, reject) => {
    // The Admin server can close an idle socket during adapter installation.
    const request = http.get(
      `http://127.0.0.1:${adminPort}${pathname}`,
      { agent: false, signal: AbortSignal.timeout(timeoutMs) },
      resolve,
    );
    request.once("error", reject);
  });
}

async function readState(id) {
  const state = await states.getStateAsync(`desearch.0.${id}`);
  assert.ok(
    !canaryForms.some((value) => JSON.stringify(state ?? null).includes(value)),
    "Synthetic plaintext canary found in readable state",
  );
  return state;
}

function describeCommandState(id, state) {
  return {
    id,
    val: state?.val ?? null,
    ack: state?.ack ?? null,
    ts: state?.ts ?? null,
  };
}

async function readCommandStates() {
  return Promise.all(
    firstCommandStates.map(async (id) =>
      describeCommandState(id, await readState(id)),
    ),
  );
}

async function reportFirstCommand(before) {
  const logDir = path.join(host, "log");
  const logs = [path.join(host, "controller.log")];
  if (fs.existsSync(logDir)) {
    logs.push(
      ...fs
        .readdirSync(logDir)
        .filter((file) => /^iobroker\.[\d-]+\.log$/.test(file))
        .map((file) => path.join(logDir, file)),
    );
  }
  const controllerLog = logs
    .map((file) => fs.readFileSync(file, "utf8"))
    .join("\n");
  const cliLog = fs.readFileSync(path.join(host, "README-trigger.log"), "utf8");
  const trace = {
    before,
    events: firstCommandEvents,
    after: await readCommandStates(),
    fixtureRequests: fixtureRequestCount,
    verifiedRequests: requests.length,
    fixtureTlsErrors,
    cliOutput: cliLog.trim().split("\n").slice(-5),
    controllerExcerpt: controllerLog
      .split("\n")
      .filter((line) => /\bdesearch\.0\b/.test(line))
      .slice(-12),
  };
  firstCommandEvents = undefined;
  assert.ok(
    !canaryForms.some((value) =>
      [controllerLog, cliLog, JSON.stringify(trace)].some((content) =>
        content.includes(value),
      ),
    ),
    "Synthetic canary found in first-command diagnostics",
  );
  writeJson(path.join(output, "first-command.json"), trace);
  console.log(
    `First README command (canary scan: zero matches): ${JSON.stringify(trace)}`,
  );
}

function trigger(ack = false) {
  return states.setStateAsync("desearch.0.control.search", { val: true, ack });
}

async function waitForStatus(status, items = [], connected = false) {
  await until(async () => {
    const current = await readState("info.status");
    return current?.val === status && current.ack === true;
  }, status);
  const results = await readState("results.items");
  const connection = await readState("info.connection");
  assert.equal(results.ack, true);
  assert.equal(connection.ack, true);
  assert.deepEqual(JSON.parse(results.val), items);
  assert.equal(connection.val, connected);
}

function record(check) {
  checks.push(check);
  console.log(`PASS ${check}`);
}

function enqueue(name, send, filter = domain) {
  const entry = {
    name,
    send,
    body: filter
      ? { ...requestTemplate, include_domains: [filter] }
      : requestTemplate,
  };
  expected.push(entry);
  return entry;
}

function json(response, status, body, headers = {}) {
  response.writeHead(status, {
    "content-type": "application/json",
    ...headers,
  });
  response.end(JSON.stringify(body));
}

async function serve(req, res) {
  fixtureRequestCount++;
  const entry = expected.shift();
  try {
    assert.ok(entry, "Unexpected request");
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString());
    assert.ok(req.headers.authorization === key, "Raw Authorization differs");
    assert.ok(
      req.method === "POST" && req.url === "/search",
      "Method or path differs",
    );
    assert.ok(
      req.headers.host.split(":")[0] === "api.desearch.ai",
      "Host differs",
    );
    assert.ok(
      req.headers["content-type"] === "application/json",
      "Content type differs",
    );
    assert.ok(
      JSON.stringify(body) === JSON.stringify(entry.body),
      "Body differs from Search contract",
    );
    requests.push({
      scenario: entry.name,
      receivedAt: new Date().toISOString(),
      path: "/search",
      method: "POST",
      host: "api.desearch.ai",
      rawAuthorizationVerified: true,
      body: entry.body,
    });
    res.once("close", () => {
      entry.closed = true;
    });
    await entry.send(res);
  } catch {
    fixtureErrors.push(entry?.name || "unexpected request");
    res.destroy();
  }
}

async function startFixture() {
  const configFile = path.join(host, "tls.cnf");
  fs.writeFileSync(
    configFile,
    "[req]\ndistinguished_name = dn\n[dn]\n[extensions]\nsubjectAltName=DNS:api.desearch.ai\n",
  );
  run(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=api.desearch.ai",
      "-config",
      configFile,
      "-extensions",
      "extensions",
      "-keyout",
      "fixture.key",
      "-out",
      "fixture.crt",
    ],
    "openssl",
  );
  fixture = https.createServer(
    {
      key: fs.readFileSync(path.join(host, "fixture.key")),
      cert: fs.readFileSync(path.join(host, "fixture.crt")),
    },
    (req, res) => void serve(req, res),
  );
  fixture.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  fixture.on("tlsClientError", (error) => {
    fixtureTlsErrors.push(error.code || "UNKNOWN");
  });
  return listen(fixture);
}

async function startHost(fixturePort) {
  run(
    "npm",
    [
      "install",
      "--save-exact",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "iobroker.js-controller@7.2.5",
      "iobroker.admin@8.3.15",
    ],
    "host-install",
  );
  const reserve = [net.createServer(), net.createServer(), net.createServer()];
  const [objectPort, statePort, adminPort] = await Promise.all(
    reserve.map(listen),
  );
  await Promise.all(reserve.map(close));

  fs.mkdirSync(data);
  const controllerDir = path.dirname(cliPath);
  const config = JSON.parse(
    fs.readFileSync(path.join(controllerDir, "conf/iobroker-dist.json")),
  );
  config.system.hostname = "desearch-qa";
  config.system.compact = true;
  config.objects = {
    ...config.objects,
    host: "127.0.0.1",
    port: objectPort,
    dataDir: data,
  };
  config.states = {
    ...config.states,
    host: "127.0.0.1",
    port: statePort,
    dataDir: data,
  };
  config.plugins = {};
  writeJson(path.join(data, "iobroker.json"), config);
  cli("host-setup", "setup", "first");
  // The controller keeps the root manifest only if it has a version.
  const manifestPath = path.join(host, "package.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath));
  manifest.name = "iobroker.core";
  manifest.version = "1.0.0";
  manifest.private = true;
  manifest.dependencies = {
    ...manifest.dependencies,
    "iobroker.js-controller": "7.2.5",
    "iobroker.admin": "8.3.15",
  };
  writeJson(manifestPath, manifest);
  cli(
    "admin-bind",
    "set",
    "admin.0",
    "--bind",
    "127.0.0.1",
    "--port",
    String(adminPort),
  );

  const log = fs.openSync(path.join(host, "controller.log"), "w");
  controller = spawn(
    process.execPath,
    [path.join(controllerDir, "controller.js")],
    {
      cwd: host,
      env: {
        ...env,
        NODE_OPTIONS: `--require=${JSON.stringify(
          path.join(__dirname, "redirect-search.cjs"),
        )}`,
        NODE_TLS_REJECT_UNAUTHORIZED: "1",
        DESEARCH_FIXTURE_PORT: String(fixturePort),
        DESEARCH_FIXTURE_CERT: path.join(host, "fixture.crt"),
      },
      stdio: ["ignore", log, log],
    },
  );
  fs.closeSync(log);

  await until(async () => {
    assert.ok(controller.exitCode === null, "Controller exited unexpectedly");
    try {
      const response = await getAdmin(adminPort, "/", 1000);
      response.destroy();
      return response.statusCode >= 200 && response.statusCode < 300;
    } catch {
      return false;
    }
  }, "Admin");

  const hostRequire = createRequire(path.join(host, "package.json"));
  const { Client: Objects } = hostRequire("@iobroker/db-objects-jsonl");
  const { Client: States } = hostRequire("@iobroker/db-states-jsonl");
  const noop = () => {};
  const logger = {
    silly: noop,
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
  };
  await Promise.all([
    new Promise((resolve) => {
      objects = new Objects({
        connection: config.objects,
        logger,
        connected: resolve,
      });
    }),
    new Promise((resolve) => {
      states = new States({
        connection: config.states,
        logger,
        connected: resolve,
        change: (id, state) => {
          if (firstCommandEvents) {
            firstCommandEvents.push(describeCommandState(id, state));
          }
        },
      });
    }),
  ]);
  await Promise.all(
    firstCommandStates.map((id) => states.subscribe(`desearch.0.${id}`)),
  );
  assert.equal(
    (await objects.getObjectAsync("system.adapter.admin.0")).common.version,
    "8.3.15",
  );
  assert.equal(
    hostRequire("iobroker.js-controller/package.json").version,
    "7.2.5",
  );
  return adminPort;
}

async function install(adminPort) {
  const archiveName = "iobroker.desearch-0.1.0.tgz";
  fs.copyFileSync(archive, path.join(host, archiveName));
  assert.ok(
    fs
      .readFileSync(archive)
      .equals(fs.readFileSync(path.join(host, archiveName))),
  );
  cli("adapter-install", "url", `./${archiveName}`, "desearch");
  cli("adapter-add", "add", "desearch");
  const configResponse = await getAdmin(
    adminPort,
    "/adapter/desearch/jsonConfig.json",
    5000,
  );
  try {
    assert.equal(
      configResponse.statusCode,
      200,
      "Admin did not serve the JSON configuration",
    );
    const admin = await readJson(configResponse);
    assert.equal(admin.items.apiKey.type, "password");
  } finally {
    configResponse.destroy();
  }
  const instance = await objects.getObjectAsync(instanceId);
  assert.equal(instance.common.version, "0.1.0");
  assert.equal(instance.common.enabled, false);
  assert.deepEqual(instance.encryptedNative, ["apiKey"]);
  assert.deepEqual(instance.protectedNative, ["apiKey"]);

  const hostRequire = createRequire(path.join(host, "package.json"));
  const { tools } = hostRequire("@iobroker/js-controller-common-db");
  const system = await objects.getObjectAsync("system.config");
  const encryptedKey = tools.encrypt(system.native.secret, key);
  instance.native = { apiKey: encryptedKey, query, domain };
  await objects.setObjectAsync(instanceId, instance);
  const stored = (await objects.getObjectAsync(instanceId)).native.apiKey;
  assert.ok(
    stored !== key &&
      stored === encryptedKey &&
      tools.decrypt(system.native.secret, stored) === key,
    "Encrypted storage check failed",
  );
  run(
    process.execPath,
    [
      "-e",
      `
    const path = require("node:path");
    const { Adapter } = require("@iobroker/js-controller-adapter");
    const adapter = new Adapter({
      name: "desearch-probe",
      instance: 0,
      dirname: path.join(process.cwd(), "node_modules/iobroker.desearch"),
    });
    adapter.once("ready", async () => {
      try {
        const foreign = await adapter.getForeignObjectAsync("system.adapter.desearch.0");
        process.exit(foreign?.native?.query && !("apiKey" in foreign.native) ? 0 : 1);
      } catch {
        process.exit(1);
      }
    });
  `,
    ],
    "protected-native-probe",
  );
  record(
    "A foreign adapter could read the configured query but could not read protectedNative.apiKey",
  );
  const dump = {};
  for (const name of objectIds) {
    const id = `desearch.0.${name}`;
    const obj = await objects.getObjectAsync(id);
    assert.ok(obj, `Missing object ${id}`);
    dump[id] = { type: obj.type, common: obj.common, native: obj.native };
  }
  assert.equal(dump["desearch.0.control.search"].common.role, "button");
  assert.equal(
    dump["desearch.0.info.connection"].common.role,
    "indicator.connected",
  );
  assert.equal(dump["desearch.0.results.items"].common.role, "json");
  writeJson(path.join(output, "iobroker-objects.json"), dump);
  record(
    "Exact archive installed on js-controller 7.2.5 and Admin 8.3.15; password field, encrypted storage, protection metadata and object roles verified",
  );
}

async function scenario(
  name,
  status,
  send,
  items = [],
  connected = false,
  filter = domain,
) {
  const before = requests.length;
  enqueue(name, send, filter);
  await trigger();
  await until(() => requests.length > before, name);
  await waitForStatus(status, items, connected);
  assert.equal(requests.length, before + 1);
  record(`${name} returned ${status}`);
}

async function exercise() {
  await trigger();
  cli("adapter-start", "start", "desearch.0");
  await until(async () => {
    const button = await readState("control.search");
    return button?.val === false && button.ack === true;
  }, "initial button reset");
  await waitForStatus("idle");
  await trigger(true);
  await delay(600);
  assert.equal(requests.length, 0);
  record("No request on startup or on an acknowledged button write");

  enqueue("First minute-spaced command", (res) =>
    json(res, 200, {
      results: Array.from({ length: 11 }, () => ({
        ...item,
        page_text: "excluded",
      })),
    }),
  );
  const before = await readCommandStates();
  firstCommandEvents = [];
  try {
    cli(
      "README-trigger",
      "state",
      "set",
      "desearch.0.control.search",
      "true",
      "false",
    );
    await waitForStatus("success", Array(10).fill(item), true);
  } finally {
    await reportFirstCommand(before);
  }
  await delay(61000);
  await scenario(
    "Second minute-spaced command (empty results)",
    "no_results",
    (res) => json(res, 200, { results: [] }),
    [],
    true,
  );
  const gap =
    Date.parse(requests[1].receivedAt) - Date.parse(requests[0].receivedAt);
  assert.ok(gap >= 60000);
  record(
    `README trigger returned ten title/URL pairs; the two responses were triggered ${
      gap
    } ms apart`,
  );

  await scenario("Malformed JSON", "malformed_response", (res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{broken");
  });
  await scenario("Malformed result shape", "malformed_response", (res) =>
    json(res, 200, { results: {} }),
  );
  await scenario("401 with reflected canary", "invalid_credentials", (res) =>
    json(res, 401, { error: key }),
  );
  await scenario("402 quota", "quota_or_rate_limit", (res) =>
    json(res, 402, { error: key }),
  );
  await scenario("429 rate limit", "quota_or_rate_limit", (res) =>
    json(res, 429, { error: key }),
  );
  await scenario("Redirect with reflected body", "redirect_rejected", (res) =>
    json(
      res,
      307,
      { error: key },
      { location: "https://api.desearch.ai/redirected" },
    ),
  );
  await scenario(
    "Result filtering and key reflection",
    "success",
    (res) =>
      json(res, 200, {
        results: [
          item,
          { ...item, title: key },
          { ...item, url: item.url + encodeURIComponent(key) },
          { ...item, url: "https://other.example/guide/" },
          { ...item, url: "http://zigbee2mqtt.io/guide/" },
        ],
      }),
    [item],
    true,
  );

  const beforeTimeout = requests.length;
  const timeout = enqueue("Timeout and simultaneous commands", (res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write("{");
  });
  await trigger();
  await until(() => requests.length > beforeTimeout, "timeout request");
  await trigger();
  await delay(200);
  await trigger();
  await waitForStatus("timeout");
  await until(() => timeout.closed, "deadline socket close");
  assert.ok(Date.now() - Date.parse(requests.at(-1).receivedAt) >= 9000);
  await delay(400);
  assert.equal(requests.length, beforeTimeout + 1);
  record(
    "Timed-out request closed without retries; two concurrent button writes made no additional request",
  );

  const beforeStop = requests.length;
  const stopped = enqueue("Stop during an active search", () => {});
  await trigger();
  await until(() => requests.length > beforeStop, "in-flight request");
  cli("adapter-stop", "stop", "desearch.0");
  await waitForStatus("stopped");
  await until(() => stopped.closed, "unload socket close");
  assert.equal(requests.length, beforeStop + 1);
  await trigger();
  await delay(500);
  assert.equal(requests.length, beforeStop + 1);
  record(
    "Stop aborted active HTTPS, cleared states, and ignored a command while stopped",
  );

  const instance = await objects.getObjectAsync(instanceId);
  instance.native.domain = "";
  instance.common.runAsCompactMode = true;
  instance.common.compactGroup = 0;
  await objects.setObjectAsync(instanceId, instance);
  cli("adapter-restart", "start", "desearch.0");
  await waitForStatus("idle");
  assert.equal((await readState("control.search")).val, false);
  await delay(500);
  assert.equal(requests.length, beforeStop + 1);
  await scenario(
    "Compact restart without a domain",
    "success",
    (res) => json(res, 200, { results: [item] }),
    [item],
    true,
    "",
  );
  const runtimeMode = await states.getStateAsync(`${instanceId}.compactMode`);
  assert.equal(runtimeMode?.val, true, "Controller must report compact mode");
  assert.equal(runtimeMode.ack, true);
  assert.equal(expected.length, 0);
  assert.deepEqual(fixtureErrors, []);
  record(
    "Compact-mode restart reset the stale button and results without a startup request",
  );
}

async function cleanupAdapter() {
  cli("adapter-stop-after-restart", "stop", "desearch.0");
  await waitForStatus("stopped");
  cli("adapter-remove", "del", "desearch");
  await until(
    async () => !(await objects.getObjectAsync(instanceId)),
    "instance removal",
  );
  assert.ok(
    !(await objects.getObjectAsync("system.adapter.desearch")),
    "Adapter object remains after removal",
  );
  for (const name of objectIds) {
    assert.ok(
      !(await objects.getObjectAsync(`desearch.0.${name}`)),
      "Adapter state object remains after removal",
    );
  }
  assert.ok(
    !fs.existsSync(path.join(host, "node_modules/iobroker.desearch")),
    "Adapter package remains after removal",
  );
  assert.equal(expected.length, 0);
  assert.deepEqual(fixtureErrors, []);
  record(
    "Stopped and removed adapter package, instance, and all adapter objects",
  );
}

function plaintextScan() {
  const needles = canaryForms.map((value) => Buffer.from(value));
  const skip = new Set(["node_modules", ".git", ".tgz"]);
  const roots = [source, host, output];
  let count = 0;
  let bytes = 0;

  function scan(content) {
    count++;
    bytes += content.length;
    assert.ok(
      !needles.some((needle) => content.includes(needle)),
      "Synthetic plaintext canary found",
    );
  }

  for (const root of roots) {
    for (const entry of fs.readdirSync(root, { recursive: false })) {
      walk(path.join(root, entry));
    }
  }
  scan(gunzipSync(fs.readFileSync(archive)));
  console.log(
    `PASS plaintext scan: ${count} files or streams, ${
      bytes
    } bytes, zero matches`,
  );
  return { samples: count, bytes, matches: 0 };

  function walk(file) {
    const stat = fs.lstatSync(file);
    if (skip.has(path.basename(file)) || path.extname(file) === ".tgz") {
      return;
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(file)) {
        walk(path.join(file, entry));
      }
    } else if (stat.isFile()) {
      scan(fs.readFileSync(file));
    }
  }
}

async function closeHost() {
  await Promise.allSettled([objects?.destroy(), states?.destroy()]);
  if (controller?.exitCode === null) {
    const exit = once(controller, "exit");
    controller.kill("SIGTERM");
    const exited = await Promise.race([
      exit.then(() => true),
      delay(8000, false, { ref: false }),
    ]);
    if (!exited) {
      controller.kill("SIGKILL");
      await exit;
    }
  }
  for (const socket of sockets) {
    socket.destroy();
  }
  if (fixture) {
    await close(fixture);
  }
}

(async () => {
  fs.mkdirSync(output, { recursive: true });
  console.log(`Fresh ioBroker host: ${host}`);
  console.log(`Sanitized output: ${output}`);
  let passed = false;
  try {
    assert.equal(process.version, "v22.22.2");
    const adminPort = await startHost(await startFixture());
    await install(adminPort);
    await exercise();
    await cleanupAdapter();
    passed = true;
  } finally {
    await closeHost();
  }
  if (passed) {
    writeJson(path.join(output, "fixture-requests.json"), requests);
    const report = {
      node: process.version,
      platform: `${process.platform} ${process.arch} ${os.release()}`,
      controller: "7.2.5",
      admin: "8.3.15",
      sha256: createHash("sha256")
        .update(fs.readFileSync(archive))
        .digest("hex"),
      requests: requests.length,
      checks,
    };
    const reportFile = path.join(output, "installed-checks.json");
    writeJson(reportFile, report);
    report.plaintextScan = plaintextScan();
    writeJson(reportFile, report);
    fs.rmSync(host, { recursive: true, force: true });
  }
})().catch((error) => {
  // Keep the failure summary independent from request data and response bodies.
  let message = String(error.stack || error);
  for (const value of canaryForms) {
    message = message.replaceAll(value, "[redacted]");
  }
  console.error(message);
  process.exitCode = 1;
});
