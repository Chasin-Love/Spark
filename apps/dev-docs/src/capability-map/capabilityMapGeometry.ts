export const CAPABILITY_NODE_WIDTH = 264;
export const CAPABILITY_NODE_HEIGHT = 60;

// Reason for the fix: the real height of the bilingual title, the owner and the LOC/in-out-degree badges exceeds the old ELK top margin,
// so the title box and the child element start must share a constant, and additionally deduct the parent frame border to keep a stable clearance.
export const CAPABILITY_HEADER_CONTENT_GAP = 12;
export const CAPABILITY_GROUP_FRAME_BORDER_WIDTH = 1;
export const CAPABILITY_GROUP_HEADER_HEIGHT = 112;
export const CAPABILITY_GROUP_CONTENT_TOP =
  CAPABILITY_GROUP_FRAME_BORDER_WIDTH +
  CAPABILITY_GROUP_HEADER_HEIGHT +
  CAPABILITY_HEADER_CONTENT_GAP;
export const CAPABILITY_SYSTEM_FRAME_BORDER_WIDTH = 2;
export const CAPABILITY_SYSTEM_HEADER_HEIGHT = 88;
export const CAPABILITY_SYSTEM_CONTENT_TOP =
  CAPABILITY_SYSTEM_FRAME_BORDER_WIDTH +
  CAPABILITY_SYSTEM_HEADER_HEIGHT +
  CAPABILITY_HEADER_CONTENT_GAP;
