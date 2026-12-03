"use strict";

const https = require("node:https");

const ENDPOINT = "https://api.desearch.ai/search";
const DEADLINE_MS = 10_000;
const MAX_RESPONSE_BYTES = 128 * 1024;
const COUNT = 10;
const MAX_TITLE = 300;
const MAX_URL = 2048;

/**
 * @param {ioBroker.AdapterConfig} config Config supplied by ioBroker.
 */
function searchConfig(config) {
  const apiKey = typeof config.apiKey === "string" ? config.apiKey.trim() : "";
  const query = typeof config.query === "string" ? config.query.trim() : "";
  const domain =
    typeof config.domain === "string" ? config.domain.trim().toLowerCase() : "";
  const validDomain =
    domain.length <= 253 &&
    domain.includes(".") &&
    domain
      .split(".")
      .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    /[a-z]/.test(domain.split(".").at(-1) ?? "");

  if (
    !apiKey ||
    !/^[!-~]+$/.test(apiKey) ||
    !query ||
    Array.from(query).length > 2000 ||
    (domain && !validDomain) ||
    query.includes(apiKey) ||
    domain.includes(apiKey)
  ) {
    return null;
  }

  return { apiKey, query, domain };
}

/**
 * @param {string} value External field.
 * @param {string} apiKey Configured authorization value.
 */
function reflectsKey(value, apiKey) {
  if (value.includes(apiKey)) {
    return true;
  }
  // Decode valid escapes even when some other '%' inside the field is stray.
  return value
    .replace(/%([0-9a-f]{2})/gi, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .includes(apiKey);
}

/**
 * @param {unknown} payload Parsed API response.
 * @param {string} apiKey Configured authorization value.
 * @param {string} domain Requested hostname restriction.
 */
function selectResults(payload, apiKey, domain) {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("results" in payload) ||
    !Array.isArray(payload.results)
  ) {
    return { status: "malformed_response", items: [] };
  }
  if (!payload.results.length) {
    return { status: "no_results", items: [] };
  }

  const items = [];
  for (const result of payload.results.slice(0, COUNT)) {
    if (
      typeof result?.title !== "string" ||
      typeof result?.url !== "string" ||
      result.url.length > MAX_URL ||
      reflectsKey(result.title, apiKey) ||
      reflectsKey(result.url, apiKey)
    ) {
      continue;
    }
    let url;
    try {
      url = new URL(result.url);
    } catch {
      continue;
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (domain &&
        url.hostname !== domain &&
        !url.hostname.endsWith(`.${domain}`))
    ) {
      continue;
    }
    const title = result.title
      .replace(/\p{Cc}/gu, " ")
      .trim()
      .slice(0, MAX_TITLE);
    if (
      title &&
      url.href.length <= MAX_URL &&
      !reflectsKey(title, apiKey) &&
      !reflectsKey(url.href, apiKey)
    ) {
      items.push({ title, url: url.href });
    }
  }
  return { status: items.length ? "success" : "malformed_response", items };
}

/**
 * @param {NonNullable<ReturnType<typeof searchConfig>>} config Validated search settings.
 * @param {AbortSignal} stop Signal from ioBroker unload.
 */
async function search({ apiKey, query, domain }, stop) {
  const deadline = AbortSignal.timeout(DEADLINE_MS);
  const signal = AbortSignal.any([stop, deadline]);
  const body = JSON.stringify({
    query,
    count: COUNT,
    highlights: false,
    page_text: false,
    summary: false,
    ...(domain ? { include_domains: [domain] } : {}),
  });

  try {
    const reply = new Promise((resolve, reject) => {
      const request = https.request(
        ENDPOINT,
        {
          agent: false,
          method: "POST",
          headers: {
            Authorization: apiKey,
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
          signal,
        },
        resolve,
      );
      request.once("error", reject);
      request.end(body);
    });
    const response = await reply;

    const code = response.statusCode ?? 0;
    if (code !== 200) {
      response.destroy();
      let status = "search_failed";
      if (code >= 300 && code < 400) {
        status = "redirect_rejected";
      } else if (code === 401 || code === 403) {
        status = "invalid_credentials";
      } else if (code === 402 || code === 429) {
        status = "quota_or_rate_limit";
      }
      return { status, items: [] };
    }

    const chunks = [];
    let size = 0;
    for await (const chunk of response) {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) {
        response.destroy();
        return { status: "malformed_response", items: [] };
      }
      chunks.push(chunk);
    }
    try {
      return selectResults(
        JSON.parse(Buffer.concat(chunks).toString("utf8")),
        apiKey,
        domain,
      );
    } catch {
      return { status: "malformed_response", items: [] };
    }
  } catch {
    return {
      status: deadline.aborted ? "timeout" : "search_failed",
      items: [],
    };
  }
}

module.exports = { search, searchConfig };
