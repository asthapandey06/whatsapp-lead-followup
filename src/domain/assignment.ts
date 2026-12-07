import type { Agent, ClientConfig } from "./types.js";

/**
 * Pick which agent gets the lead.
 * - "round_robin": take turns across all active agents.
 * - "area": take turns across agents covering the lead's area; if nobody covers it
 *   (or the lead has no area), fall back to all active agents.
 *
 * `nextIndex(key)` is an atomic counter from the repository, so two leads arriving
 * at the same moment still go to different agents.
 */
export async function pickAgent(
  client: ClientConfig,
  area: string | null,
  nextIndex: (cursorKey: string) => Promise<number>,
): Promise<Agent> {
  const active = client.agents.filter((a) => a.active);
  if (active.length === 0) throw new Error(`Client ${client.id} has no active agents`);

  let pool = active;
  let cursorKey = `${client.id}:all`;

  if (client.assignment.strategy === "area" && area) {
    const wanted = area.trim().toLowerCase();
    const matching = active.filter((a) => a.areas.some((x) => x.toLowerCase() === wanted));
    if (matching.length > 0) {
      pool = matching;
      cursorKey = `${client.id}:area:${wanted}`;
    }
  }

  const index = await nextIndex(cursorKey);
  return pool[index % pool.length]!;
}
