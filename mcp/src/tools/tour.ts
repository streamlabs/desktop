/**
 * Which scene the streamer is "on", for ending a request where they were.
 *
 * The streamer switches scenes by hand too, so this can't come from the conversation. The rule:
 * the scene on screen when a tour of switches starts is home. A tour starts when the scene on
 * screen isn't the one we last switched to (they moved), or we haven't switched in a while.
 */

/** Longer than this between switches: a new tour (the streamer may have moved meanwhile). */
const TOUR_GAP_MS = 120_000;

let home: { id: string; name: string } | null = null;
let lastSwitchedTo: string | null = null;
let lastSwitchAt = 0;
/** Home is a scene the streamer switched to by hand (not one we left them on). */
let homeByStreamer = false;

/** They switched to `activeId` themselves: it isn't where we last switched to. */
function movedByHand(activeId: string): boolean {
  return lastSwitchedTo !== null && activeId !== lastSwitchedTo;
}

function tourActive(activeId: string): boolean {
  return lastSwitchedTo === activeId && Date.now() - lastSwitchAt <= TOUR_GAP_MS;
}

/** Call just before switching away from `active`. */
export function beforeSwitch(active: { id: string; name: string }): void {
  if (!home || !tourActive(active.id)) {
    homeByStreamer = movedByHand(active.id);
    home = { id: active.id, name: active.name };
  }
}

/** Call right after switching to `to`. */
export function afterSwitch(toId: string): void {
  lastSwitchedTo = toId;
  lastSwitchAt = Date.now();
}

/** The scene to end on, given the scene on screen now. */
export function homeFor(active: { id: string; name: string }): { id: string; name: string } {
  return tourActive(active.id) && home ? home : active;
}

/**
 * One line for tool results: where to end, from the scene on screen now. Says when the streamer
 * switched there by hand: the agent only knows where it left them, and without the reason it
 * second-guesses a hint that disagrees with its own memory of the conversation.
 */
export function whereToEnd(active: { id: string; name: string }): string {
  const h = homeFor(active);
  const inTour = tourActive(active.id) && !!home;
  const byHand = inTour ? homeByStreamer : movedByHand(active.id);
  const why = byHand ? ' (they switched to it themselves)' : '';
  return h.id === active.id
    ? `The streamer is on "${active.name}"${why}: end here (no switch_scene needed).`
    : `The streamer was on "${h.name}"${why}: when you are done, switch_scene back to "${h.name}".`;
}
