import type { GameState } from './game-state';

let _instructions: Record<string, string> = {};
export const setInstructions = (map: Record<string, string>) => {
  _instructions = map;
};
export const getInstruction = (type: string): string | undefined => _instructions[type];

export function interpolateInstruction(instruction: string, state: GameState): string {
  const values: Record<string, string | number> = {
    elimination_count: state.eliminations,
    players_remaining: state.playersRemaining,
    wanted_level: state.wantedLevel ?? 0,
  };
  if (state.alert) {
    Object.assign(values, {
      name: state.alert.name,
      amount: state.alert.amount,
      months: state.alert.months,
      raiders: state.alert.raiders,
      count: state.alert.streakCount,
    });
  }

  // One pass with a callback, so inserted values (e.g. a donor named "Viewer{amount}" or
  // containing "$&") are never re-interpolated.
  return instruction.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match,
  );
}
