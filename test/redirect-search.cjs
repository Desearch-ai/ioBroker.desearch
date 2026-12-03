"use strict";

const fs = require("node:fs");
const https = require("node:https");

const request = https.request;

https.request = function (url, options, callback) {
  if (typeof url !== "string" || new URL(url).hostname !== "api.desearch.ai") {
    return request.apply(this, arguments);
  }
  // Preserve the request and verify TLS for the real hostname at a loopback address.
  return request.call(
    this,
    url,
    {
      ...options,
      port: Number(process.env.DESEARCH_FIXTURE_PORT),
      family: 4,
      lookup: (_hostname, _options, callback) => callback(null, "127.0.0.1", 4),
      ca: fs.readFileSync(process.env.DESEARCH_FIXTURE_CERT),
      rejectUnauthorized: true,
    },
    callback,
  );
};
