/** Where new elements should appear: under the mouse if it's over the canvas, else the middle of the view. */
let fn: () => { x: number; y: number; over: boolean } = () => ({ x: 0, y: 0, over: false }); // over: it is the mouse
export const setSpawn = (f: typeof fn) => { fn = f; };
export const spawnPoint = () => fn();
