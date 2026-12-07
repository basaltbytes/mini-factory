/** Prints one line with the local time in front. */
export const say = (line: string): void => console.log(`${clock()} ${line}`);

/** The local time as HH:MM:SS. */
export const clock = (): string => new Date().toTimeString().slice(0, 8);
