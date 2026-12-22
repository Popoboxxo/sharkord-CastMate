/**
 * Rollen-Beschränkung für die Sichtbarkeit von Streams (`allowedRoleIds`).
 *
 * Übernommen aus stream-with-friends (0.4.2). Die Einstellung ist
 * kommagetrennt, leer heißt "alle". Rollen kommen vom Host als Zahlen
 * (`TJoinedPublicUser.roleIds`), die Einstellung als Text - deshalb wird
 * durchgehend als String verglichen.
 */

/**
 * Zerlegt den Rohwert der Einstellung in Rollen-IDs.
 *
 * Robust gegen das, was Admins tatsächlich eintippen: Leerzeichen, Semikolons,
 * doppelte Einträge und leere Segmente.
 */
export function parseAllowedRoleIds(value: unknown): string[] {
  if (typeof value !== "string" && typeof value !== "number") return [];

  const ids = String(value)
    .split(/[;,\s]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  return Array.from(new Set(ids));
}

/** True, wenn überhaupt eine Beschränkung konfiguriert ist. */
export function isRestrictionActive(allowedRoleIds: readonly string[]): boolean {
  return allowedRoleIds.length > 0;
}

/**
 * True, wenn ein Nutzer mit `roleIds` beschränkte Streams sehen darf.
 *
 * Eine leere Liste heißt ausdrücklich "alle" - das ist der Default und muss
 * sich wie "keine Beschränkung" verhalten, nicht wie "niemand".
 */
export function isAllowedByRoles(
  roleIds: readonly number[],
  allowedRoleIds: readonly string[],
): boolean {
  if (allowedRoleIds.length === 0) return true;
  return roleIds.some((roleId) => allowedRoleIds.includes(String(roleId)));
}

/**
 * Entscheidung über einen Voice-Join, wenn eine Beschränkung läuft.
 *
 * Als reine Funktion, weil genau hier der Unterschied zwischen "nur
 * ausgeblendet" und "wirklich abgewiesen" liegt: der Hook ist die einzige
 * Stelle, an der die Beschränkung durchgesetzt wird.
 */
export function joinRejection(input: {
  allowedRoleIds: readonly string[];
  userRoleIds: readonly number[];
  streamsInChannel: number;
  movedByModerator: boolean;
}): { reject: string } | undefined {
  if (input.movedByModerator) return undefined;
  if (!isRestrictionActive(input.allowedRoleIds)) return undefined;
  if (input.streamsInChannel === 0) return undefined;
  if (isAllowedByRoles(input.userRoleIds, input.allowedRoleIds)) return undefined;
  return { reject: "This channel is showing a stream that is restricted to other roles." };
}
