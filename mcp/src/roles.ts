/**
 * What an item IS in the stream, independent of its OBS source type.
 *
 * A capture card is a video capture device (dshow_input) exactly like a webcam, so the type
 * alone cannot tell them apart. The gameplay capture card is created under a fixed name, and
 * every "is this the webcam?" check goes through isCamera so the card never gets a webcam
 * frame, an NVIDIA Broadcast switch, or webcam layout rules.
 */

/** Source name of the gameplay capture card that build_scene creates. */
export const GAMEPLAY_CARD_NAME = 'Gameplay (Capture Card)';

interface Typed {
  type: string;
  name: string;
}

/** A webcam: a video capture device that is not the gameplay capture card. */
export function isCamera(i: Typed): boolean {
  return i.type === 'dshow_input' && i.name !== GAMEPLAY_CARD_NAME;
}

/** The gameplay: game capture on this PC, or the capture card for a game on another device. */
export function isGameplay(i: Typed): boolean {
  return i.type === 'game_capture' || (i.type === 'dshow_input' && i.name === GAMEPLAY_CARD_NAME);
}
