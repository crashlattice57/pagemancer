/** The command that makes a link for a new password, for somebody whose editor runs on their own computer. */

/** Where the email goes in the command the start command hands over. */
export const EMAIL = '<email>';

/** One word of a command, in quotes when a terminal would read something else into it. */
export const word = (w: string): string => (/^[\w@+%/:=,.][\w@+%/:=,.-]*$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`);

/** The command for one person, ready to paste. */
export const resetFor = (command: string, email: string): string => command.replace(EMAIL, () => word(email));
