import { merchListing, podcastEpisode, type Lane } from "./lane";

/** Every kind of thing this app can publish. Adding one is an object in lane.ts plus here. */
export const lanes: Lane[] = [podcastEpisode, merchListing];

export function laneFor(id?: string): Lane {
  return lanes.find((l) => l.id === id) ?? lanes[0]!;
}

export type { Identity } from "./settings";
