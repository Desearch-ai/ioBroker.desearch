"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { test } = require("node:test");
const { searchConfig } = require("../lib/search");

test("validates public search settings and normalizes the domain", () => {
  const apiKey = randomUUID();
  const query = "Zigbee2MQTT coordinator troubleshooting";
  assert.deepEqual(
    searchConfig({ apiKey, query: ` ${query} `, domain: " Zigbee2MQTT.IO " }),
    { apiKey, query, domain: "zigbee2mqtt.io" },
  );
  assert.deepEqual(searchConfig({ apiKey, query }), {
    apiKey,
    query,
    domain: "",
  });
  assert.ok(searchConfig({ apiKey, query: "α".repeat(2000) }));
  for (const invalid of [
    { apiKey: "" },
    { apiKey: "invalid header" },
    { query: "" },
    { query: "α".repeat(2001) },
    { query: apiKey },
    { domain: "https://zigbee2mqtt.io/" },
    { domain: "zigbee2mqtt.io:443" },
    { domain: "127.0.0.1" },
  ]) {
    assert.equal(searchConfig({ apiKey, query, ...invalid }), null);
  }
});
