type SpeechUtteranceLike = {
  lang: string
  rate: number
  voice: SpeechSynthesisVoice | null
}

type SpeechSynthesisLike<Utterance extends SpeechUtteranceLike> = {
  cancel(): void
  speak(utterance: Utterance): void
  getVoices(): SpeechSynthesisVoice[]
  addEventListener?(type: 'voiceschanged', listener: EventListener): void
}

type SpeechEnvironment<Utterance extends SpeechUtteranceLike> = {
  speechSynthesis?: SpeechSynthesisLike<Utterance>
  SpeechSynthesisUtterance?: new (text: string) => Utterance
}

export type SpeechAdapter = {
  readonly supported: boolean
  speak(text: string): boolean
  cancel(): void
}

export function createSpeechAdapter<Utterance extends SpeechUtteranceLike = SpeechSynthesisUtterance>(
  environment: SpeechEnvironment<Utterance>,
): SpeechAdapter {
  const synthesis = environment.speechSynthesis
  const Utterance = environment.SpeechSynthesisUtterance
  const supported = Boolean(synthesis && Utterance)
  let voices: SpeechSynthesisVoice[] = []

  const refreshVoices = (): void => {
    if (!synthesis) return
    try { voices = synthesis.getVoices() } catch { voices = [] }
  }

  if (supported) {
    refreshVoices()
    try { synthesis?.addEventListener?.('voiceschanged', refreshVoices) } catch { /* Progressive enhancement stays optional. */ }
  }

  const cancel = (): void => {
    try { synthesis?.cancel() } catch { /* Browser speech failures must not block text study. */ }
  }

  const speak = (text: string): boolean => {
    if (!synthesis || !Utterance) return false
    cancel()
    if (!text.trim()) return false
    refreshVoices()
    try {
      const utterance = new Utterance(text)
      utterance.lang = 'zh-CN'
      utterance.rate = 0.85
      const exact = voices.find((voice) => voice.lang === 'zh-CN')
      const chinese = exact ?? voices.find((voice) => voice.lang.toLowerCase().startsWith('zh'))
      if (chinese) utterance.voice = chinese
      synthesis.speak(utterance)
      return true
    } catch {
      return false
    }
  }

  return { supported, speak, cancel }
}
