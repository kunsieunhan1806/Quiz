const unifiedIdeograph = /^\p{Unified_Ideograph}$/u

export function isCjkIdeograph(value: string): boolean {
  return [...value].length === 1 && unifiedIdeograph.test(value)
}

export function extractCjkCharacters(text: string): string[] {
  const characters: string[] = []
  const seen = new Set<string>()

  for (const character of text) {
    if (!isCjkIdeograph(character) || seen.has(character)) continue
    seen.add(character)
    characters.push(character)
  }

  return characters
}
