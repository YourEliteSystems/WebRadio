"use strict";

module.exports = {
  name: "Electron Plugin B",
  init(context) {
    context.storage.set("owner", "B");
  }
};
