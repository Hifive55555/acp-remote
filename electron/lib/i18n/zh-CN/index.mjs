// Chinese (Simplified) backend message catalogue. Keys are the English source
// strings in the main-process modules.
import validate from "./validate.mjs";
import controller from "./controller.mjs";
import bridge from "./bridge.mjs";
import plugins from "./plugins.mjs";
import peer from "./peer.mjs";
import misc from "./misc.mjs";
import pluginHost from "./plugin-host.mjs";
import git from "./git.mjs";

export default {
  ...validate,
  ...controller,
  ...bridge,
  ...plugins,
  ...peer,
  ...misc,
  ...pluginHost,
  ...git,
};
