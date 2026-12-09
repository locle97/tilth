/**
 * The six starter Blueprints (design Appendix A), stored as plain
 * `tilth.layout/1` JSON files in `packages/shared/blueprints/`.
 */
import solo from "../blueprints/solo.json" with { type: "json" };
import splitMerge from "../blueprints/split-merge.json" with { type: "json" };
import relay from "../blueprints/relay.json" with { type: "json" };
import makerCheckers from "../blueprints/maker-checkers.json" with { type: "json" };
import bakeOff from "../blueprints/bake-off.json" with { type: "json" };
import huddle from "../blueprints/huddle.json" with { type: "json" };

export const STARTER_BLUEPRINTS: readonly unknown[] = [solo, splitMerge, relay, makerCheckers, bakeOff, huddle];
export const SOLO_BLUEPRINT_ID = "bp_solo";

export function starterBlueprint(id: string): Record<string, unknown> | null {
  const bp = STARTER_BLUEPRINTS.find((b) => (b as { id: string }).id === id);
  return bp ? (JSON.parse(JSON.stringify(bp)) as Record<string, unknown>) : null;
}
