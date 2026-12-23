const isMac = /mac|iphone|ipad/i.test(navigator.platform);

/** The modifier of "mod+" shortcuts as printed on this machine's keyboard. */
export const MOD = isMac ? '⌘' : 'Ctrl';
