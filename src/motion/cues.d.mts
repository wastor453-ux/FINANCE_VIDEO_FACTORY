export type CueKind = "item" | "callout" | "highlight" | "count" | "pill" | "bar" | "axes" | "draw" | "tile" | "arrow";
export interface ElementWindow { recipe: string; item: number | null; kind: CueKind; start: number; end: number; ease: string }
export function localWindows(pack: any, beat: any, fps: number): ElementWindow[];
export function elementWindows(pack: any, beat: any, fps: number): ElementWindow[];
export function firstFrameAtProgress(pack: any, ease: string, start: number, end: number, p: number): number;
export function countTickFrames(pack: any, ease: string, start: number, end: number, n: number): number[];
export function progress(frame: number, start: number, end: number): number;
export function pick(wins: ElementWindow[], kind: CueKind, item?: number | null): ElementWindow | undefined;
export function windowP(pack: any, w: ElementWindow | undefined, frame: number, fallback?: number): number;
