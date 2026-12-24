/**
 * Whether a tap should be eaten to open the tooltip. There is nothing to open where a
 * pointer can hover, and never for a `tapThrough` Tip: its tap must reach the element below.
 */
export const tipStealsTap = (hover: boolean, tapThrough: boolean) => !hover && !tapThrough
