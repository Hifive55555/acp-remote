// Chinese (Simplified) backend message catalogue. Keys are the English source
// strings in the main-process modules.
import validate from "./validate.mjs";
import controller from "./controller.mjs";
import plugins from "./plugins.mjs";
import peer from "./peer.mjs";
import misc from "./misc.mjs";

export default {
  ...validate,
  ...controller,
  ...plugins,
  ...peer,
  ...misc,
};
