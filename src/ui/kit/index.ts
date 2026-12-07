/**
 * Sharkord Plugin UI-Kit — public entry (CastMate copy).
 *
 * Canonical source: sharkord-meta/templates/plugin-ui/.
 */

export { tokens } from "./tokens";
export type { Tokens } from "./tokens";
export { Badge, StatusDot, Card, Button, IconButton, Panel, List } from "./primitives";
export { PLUGIN_ID, getStore, callAction, useSharkordState } from "./store";
export type { SharkordState, SharkordStore } from "./store";
