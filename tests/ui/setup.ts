/**
 * UI test setup: registers happy-dom globally so React and the UI kit render
 * against a real DOM under `bun test`. Loaded as a bun test preload
 * (bunfig.toml [test].preload), before @testing-library/react is imported.
 *
 * Canonical source: sharkord-meta/templates/plugin-ui/testing/setup.ts.
 */

import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterEach } from "bun:test";

if (!(globalThis as { __SHARKORD_UI_DOM__?: boolean }).__SHARKORD_UI_DOM__) {
  GlobalRegistrator.register();
  (globalThis as { __SHARKORD_UI_DOM__?: boolean }).__SHARKORD_UI_DOM__ = true;
}

// Cleanup only after the DOM globals exist (testing-library binds to document
// at import time). Unmounts trees between tests so document.body never bleeds.
const { cleanup } = require("@testing-library/react") as typeof import("@testing-library/react");
afterEach(() => cleanup());
