// The gateway provider runs in the dedicated binary transport worker via
// `transportMain` in plugin.json. This main entry stays intentionally empty so
// the plugin can later contribute settings/UI contributions without mixing
// them with the transport worker.
export default function activate() {}
