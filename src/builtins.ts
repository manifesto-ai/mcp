const BUILTIN_EFFECT_PREFIXES = ["array.", "record.", "system."] as const;

export function isBuiltinEffectType(effectType: string): boolean {
  return BUILTIN_EFFECT_PREFIXES.some((prefix) => effectType.startsWith(prefix));
}
