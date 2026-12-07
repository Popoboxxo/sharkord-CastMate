/**
 * CastMate client entry (S1).
 *
 * The host requires a client bundle for every plugin (plugins/index.ts:
 * "Plugin client entry file not found"), and it reads components as
 * `mod.components[slotId]` (features/server/plugins/actions.ts). S1 is
 * server-only, so this exports an empty map: the plugin loads, registers its
 * commands, and renders nothing.
 *
 * S2 adds VOICE_CONTROLS, USER_SETTINGS and HOME_SCREEN here.
 */

export const components = {};
