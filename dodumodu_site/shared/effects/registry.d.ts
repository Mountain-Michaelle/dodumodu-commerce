export interface EffectDef {
  id: string; name: string; version: string;
  parts: Array<[string, number]>; hold: number; strikes: number;
}
export declare const EFFECTS: readonly EffectDef[];
export declare const EFFECT_IDS: readonly string[];
export declare const DEFAULT_EFFECT_ID: string;
export declare const EFFECT_LIMITS: { readonly main: number; readonly sub: number; readonly texts: number };
export declare const EFFECT_WHEN: readonly ["any", "sunday"];
export declare const DEFAULT_EFFECT_TEXTS: ReadonlyArray<{ main: string; sub: string; when: "any" | "sunday"; on: boolean }>;
export declare function effectById(id: string): EffectDef | null;
