# Desearch

Search public smart home troubleshooting and maintenance documentation from an ioBroker dashboard or script. The adapter sends the configured query and optional documentation domain to the [Desearch Search API](https://www.desearch.ai/docs/api-reference/post-search). It returns up to 10 titles and HTTPS links.

## Requirements

- Node.js 22 or newer.
- ioBroker js-controller 7.2.5 or newer and Admin 8.3.15 or newer. The QA matrix uses Node.js 22.22.2, npm 10.9.7, js-controller 7.2.5 and Admin 8.3.15.
- An active Desearch API key. Request usage may incur charges. See [Search API pricing](https://www.desearch.ai/docs/guide/apis/search-api#pricing).

## Install and configure

1. On the ioBroker host, install the local archive and add an instance. Run these commands from the ioBroker directory with the archive saved there as `iobroker.desearch-0.1.0.tgz`.

   ```sh
   iobroker url ./iobroker.desearch-0.1.0.tgz desearch
   iobroker add desearch
   ```

2. In Admin, open the instance configuration. Set the API key, a public search phrase such as `Zigbee2MQTT coordinator troubleshooting`, and optionally a domain such as `zigbee2mqtt.io`. Enter only a hostname in the domain field. Use a public query of up to 2,000 characters and leave out device identifiers, addresses, logs, and other private information. Admin encrypts and protects the key in the instance configuration.
3. Save the settings and enable the instance. The example targets the [Zigbee2MQTT documentation](https://www.zigbee2mqtt.io/guide/faq/).

## Run a search

For instance 0, issue an ioBroker state write with value `true` and `ack=false` to `desearch.0.control.search`. A dashboard button can send the same command. On the ioBroker host, the equivalent command is:

```sh
iobroker state set desearch.0.control.search true false
```

Read these states after the command. Substitute your instance number if it differs.

| State | Value |
| --- | --- |
| `desearch.0.results.items` | JSON string containing an array of objects with `title` and `url`. |
| `desearch.0.info.status` | `success` or `no_results` when the search completes. |
| `desearch.0.info.connection` | `true` once the API has returned a valid response for the current search, including an empty result. |

The adapter clears previous results at startup and when a search begins. It makes one request per accepted command with a 10-second deadline. Commands received during a search are discarded. The instance stays idle until a command arrives. It never opens result links or reads devices.

A failed search leaves an empty result array and a false connection state. Inspect the status for `configuration_required`, `invalid_credentials`, `quota_or_rate_limit`, `timeout`, `redirect_rejected`, `malformed_response`, or `search_failed`.

## Stop or remove

On the ioBroker host, stop instance 0 before removing the adapter. `iobroker del desearch` removes the package and its instances, settings, and states. To resume a stopped instance, use the start command.

```sh
iobroker stop desearch.0
iobroker start desearch.0
iobroker stop desearch.0
iobroker del desearch
```

## Build and verify

Run in a clean checkout with Node.js 22.22.2, npm 10.9.7 and OpenSSL on the path.

```sh
npm ci
npm run lint
npm run check
npm test
npm run test:integration
npm pack --dry-run
npm pack
npm run test:installed -- ./iobroker.desearch-0.1.0.tgz
```

The installed-package test uses a separate loopback ioBroker controller and a local HTTPS fixture, with no Desearch key or API usage required. It writes a sanitized object export and test results to the output directory reported by the test.

## Changelog

### 0.1.0

- Add on-demand public documentation searches with optional domain filtering.
- Expose result titles, HTTPS links, and search status as ioBroker states.
