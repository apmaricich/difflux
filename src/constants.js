/**
 * Shared constants for the Difflux CLI.
 */

export const DEFAULT_INTERVAL_MS = 1000;
export const MAX_INTERVAL_MS = 60000;
export const MIN_INTERVAL_MS = 1;

// Status bar layout: 1 row top, 1 row bottom
export const STATUS_BAR_ROWS = 2;

export const GIT_NO_COLOR = "--no-color";
export const GIT_NO_EXT_DIFF = "--no-ext-diff";
export const GIT_NO_RENAMES = "--no-renames";
export const GIT_UNIFIED_0 = "--unified=0";
export const GIT_NUMSTAT = "--numstat";
export const GIT_SEPARATOR = "-z";

export const ANSI = {
  RESET: "\x1b[0m",
  BLUE: "\x1b[34m",
  GREEN: "\x1b[32m",
  RED: "\x1b[31m",
  BOLD: "\x1b[1m",
  DIM: "\x1b[2m",
  BOLD_BLUE: "\x1b[1;34m",
  YELLOW: "\x1b[33m",
  MAGENTA: "\x1b[35m",
  CYAN: "\x1b[36m",
  UNDERLINE: "\x1b[4m",
  REVERSE: "\x1b[7m",
  BG_LIGHT_GRAY: "\x1b[48;5;250m",
  BG_GREEN: "\x1b[42m",
  BG_RED: "\x1b[41m",
  BG_GREEN_SUBTLE: "\x1b[48;2;10;79;10m",
  BG_RED_SUBTLE: "\x1b[48;2;79;10;10m",
  FG_BLACK: "\x1b[30m",
  ORANGE_BG: "\x1b[48;5;208m",
  BG_SELECTION: "\x1b[48;5;236m",
  // Site-palette truecolor colors (matches the kb3wry.net/difflux site).
  BG_DEEP: "\x1b[48;2;22;26;36m",
  FG_TEXT: "\x1b[38;2;221;227;238m",
  FG_DIM: "\x1b[38;2;139;148;158m",
  FG_GREEN_DEEP: "\x1b[38;2;63;185;80m",
};

export const TERMINAL = {
  CLEAR_SCREEN: "\x1b[H\x1b[2J",
};
