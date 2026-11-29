// last known full-detail (not zoomed-out) card heights, so layout never depends on zoom level
export const fullH = new Map<string, number>();
// frame title bar heights: a title wrapped onto several lines needs more room above the frame's contents
export const headH = new Map<string, number>();
