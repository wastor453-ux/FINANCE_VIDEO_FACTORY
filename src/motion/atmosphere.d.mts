export const BLOOM_ROLES: string[];
export function resolveRole(color: any, role: string): string;
export function checkAtmosphere(a: any): string[];
export function bloomsAt(frame: number, atmo: any, color: any, cam?: { x: number; y: number }, fps?: number, seed?: string, W?: number, H?: number): { x: number; y: number; radius: number; opacity: number; color: string }[];
export const rimShadow: (rim: any, light: string, withAlpha: (hex: string, a: number) => string) => string;
