// Interaction adjustment: tables can already be browsed fully inside the message stream; keeping a fullscreen entry would interrupt the reading path.
// Table zoom is uniformly disabled here, keeping only lightweight actions like copy/export; the message body and the reasoning panel share this one config.
export const STREAMDOWN_CONTROLS = {
  table: {
    fullscreen: false,
  },
} as const;
