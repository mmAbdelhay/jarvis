// Whether the machine on screen is this phone's own Linux, for the words and numbers that differ
// there. Set by the machine's tree (app/_layout.tsx) before it renders.

let onThisPhone = false;

export function setOnThisPhone(value: boolean): void {
  onThisPhone = value;
}

export const isOnThisPhone = (): boolean => onThisPhone;
