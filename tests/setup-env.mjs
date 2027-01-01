// Pin the test suite locale at process startup.
// `node --env-file=tests/test.env` does not overwrite variables already set by
// the parent shell, so an inherited ACP_REMOTE_LOCALE=en would otherwise leak
// into tests. This preload runs before test files (and in `node --test` child
// processes) and always selects the Chinese catalogue the assertions expect.
process.env.ACP_REMOTE_LOCALE = "zh-CN";
