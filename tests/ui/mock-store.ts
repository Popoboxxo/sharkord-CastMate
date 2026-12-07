/**
 * Mock Sharkord host store for UI tests.
 *
 * Installs a controllable fake `window.__SHARKORD_STORE__` so slot components
 * render and dispatch actions without the real host.
 *
 * Canonical source: sharkord-meta/templates/plugin-ui/testing/mock-store.ts.
 */

import type { SharkordState, SharkordStore } from "../../src/ui/kit/store";

export type ActionHandler = (payload?: unknown) => unknown | Promise<unknown>;

export interface MockStore {
  store: SharkordStore;
  state: SharkordState;
  setState: (patch: Partial<SharkordState>) => void;
  onAction: (name: string, handler: ActionHandler) => void;
  /** Recorded executePluginAction calls, including the plugin id. */
  actionCalls: Array<{ pluginId: string; name: string; payload?: unknown }>;
  uninstall: () => void;
}

const DEFAULT_STATE: SharkordState = {
  users: [],
  channels: [],
  ownUserId: undefined,
  selectedChannelId: undefined,
  currentVoiceChannelId: undefined,
};

export function installMockStore(initial: Partial<SharkordState> = {}): MockStore {
  const state: SharkordState = { ...DEFAULT_STATE, ...initial };
  const listeners = new Set<() => void>();
  const handlers = new Map<string, ActionHandler>();
  const actionCalls: MockStore["actionCalls"] = [];

  const notify = () => {
    for (const l of listeners) l();
  };

  const store: SharkordStore = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    actions: {
      sendMessage: async () => {},
      selectChannel: () => {},
      executePluginAction: async <TRes = unknown>(pluginId: string, name: string, payload?: unknown) => {
        actionCalls.push({ pluginId, name, payload });
        const handler = handlers.get(name);
        return (handler ? await handler(payload) : undefined) as TRes;
      },
    },
  };

  (window as unknown as { __SHARKORD_STORE__?: SharkordStore }).__SHARKORD_STORE__ = store;

  return {
    store,
    state,
    setState: (patch) => {
      Object.assign(state, patch);
      notify();
    },
    onAction: (name, handler) => handlers.set(name, handler),
    actionCalls,
    uninstall: () => {
      delete (window as unknown as { __SHARKORD_STORE__?: SharkordStore }).__SHARKORD_STORE__;
    },
  };
}
