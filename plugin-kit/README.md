# Bundled plugin developer kit

`acp-plugin-kit.tar.gz` is shipped in packaged builds as `resources/plugin-kit/`
and unpacked into the workspace prepared by **Settings → Plugins → Developer →
Let AI build a plugin**.

It is generated from the `acp-remote-extensions` developer kit sources plus this
repository's `electron/lib/` plugin runtime:

```sh
node scripts/prepare-plugin-kit.mjs          # regenerate when ../acp-remote-extensions exists
node scripts/prepare-plugin-kit.mjs --check  # fail if the snapshot is stale
```

`pnpm build` runs the sync automatically when the sibling extensions checkout
is available. Standalone CI/release checkouts without that sibling use this
checked-in snapshot, so update it before releasing SDK, CLI, skill or runtime
changes.
