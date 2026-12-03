"use strict";

const { Adapter } = require("@iobroker/adapter-core");
const { search, searchConfig } = require("./lib/search");

class Desearch extends Adapter {
  readyTask;

  searchTask;

  stopSearch = new AbortController();

  /** @param {Partial<Omit<ioBroker.AdapterOptions, "objects" | "states">>} options ioBroker startup options. */
  constructor(options = {}) {
    super({ ...options, name: "desearch" });
    this.on("ready", () => {
      this.readyTask = this.onReady().catch(() =>
        this.log.error("Could not initialize search states."),
      );
    });
    this.on("stateChange", (id, state) => this.onCommand(id, state));
    this.on("unload", (callback) => {
      this.stopSearch.abort();
      void this.onUnload()
        .catch(() => this.log.warn("Could not clear search states on stop."))
        .finally(callback);
    });
  }

  async onReady() {
    await this.setStateAsync("control.search", false, true);
    await this.clearResults("idle");
    if (!this.stopSearch.signal.aborted) {
      await this.subscribeStatesAsync("control.search");
    }
  }

  /**
   * @param {string} id Changed state ID.
   * @param {ioBroker.State | null | undefined} state Changed state value and acknowledgment.
   */
  onCommand(id, state) {
    if (
      id !== `${this.namespace}.control.search` ||
      state?.ack !== false ||
      state.val !== true ||
      this.stopSearch.signal.aborted
    ) {
      return;
    }

    if (this.searchTask) {
      void this.setStateAsync("control.search", false, true).catch(() =>
        this.log.warn("Could not acknowledge search command."),
      );
      return;
    }

    this.searchTask = this.runSearch()
      .catch(() => {
        this.log.error("Could not update search states.");
      })
      .finally(() => {
        this.searchTask = undefined;
      });
  }

  async runSearch() {
    await this.setStateAsync("control.search", false, true);
    await this.clearResults("searching");
    if (this.stopSearch.signal.aborted) {
      return;
    }

    const config = searchConfig(this.config);
    if (!config) {
      await this.setStateAsync("info.status", "configuration_required", true);
      return;
    }

    const { status, items } = await search(config, this.stopSearch.signal);
    if (this.stopSearch.signal.aborted) {
      return;
    }
    if (status === "success" || status === "no_results") {
      await this.setStateAsync("results.items", JSON.stringify(items), true);
      await this.setStateAsync("info.connection", true, true);
    }
    await this.setStateAsync("info.status", status, true);
  }

  /** @param {string} status Status after clearing previous results. */
  async clearResults(status) {
    await this.setStateAsync("results.items", "[]", true);
    await this.setStateAsync("info.connection", false, true);
    await this.setStateAsync("info.status", status, true);
  }

  async onUnload() {
    await Promise.allSettled([this.readyTask, this.searchTask]);
    await this.clearResults("stopped");
  }
}

if (require.main === module) {
  new Desearch();
} else {
  module.exports = (options) => new Desearch(options);
}
