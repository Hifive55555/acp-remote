// Each embedded controller listens on a new loopback port. WebView localStorage
// changes origin with that port, so keep UI preferences in the app sandbox.
type AndroidPreferences = {
  getPreference(key: string): string | null;
  setPreference(key: string, value: string | null): void;
};

function nativePreferences() {
  return typeof window === "undefined" ? undefined :
    (window as Window & { acpPreferences?: AndroidPreferences }).acpPreferences;
}

export function readPreference(key: string) {
  const native = nativePreferences();
  return native ? native.getPreference(key) : window.localStorage.getItem(key);
}

export function savePreference(key: string, value: string | null) {
  const native = nativePreferences();
  if (native) native.setPreference(key, value);
  else if (value === null) window.localStorage.removeItem(key);
  else window.localStorage.setItem(key, value);
}
