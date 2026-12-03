/* electron-builder never copies a top-level node_modules into extra resources, so prepare.js ships it
   as _modules; it gets its real name back here, before the installer is made. Without that, Node
   would search the folders above the install for modules first and could load the wrong versions. */
const fs = require("fs");
const path = require("path");

exports.default = async (ctx) => {
  const server = path.join(ctx.appOutDir, "resources", "server");
  fs.renameSync(path.join(server, "_modules"), path.join(server, "node_modules"));
};
