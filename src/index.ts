// SDK 2 entry point (Sharkord v0.0.33).
//
// The host loader imports this module and requires named exports:
//   onLoad    (mandatory)
//   onUnload  (optional)
//   onUpgrade (optional, runs BEFORE onLoad when the installed version changed)
//
// There is no default export and no plugin-config factory. Metadata (name,
// version, logo, description) comes from the manifest.json written by the build.

export { onLoad, onUnload } from "./server";
