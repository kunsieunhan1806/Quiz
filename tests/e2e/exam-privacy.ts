function renderedHtmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\u00a0', '&nbsp;')
}

export function hasResidualSpeechTextInHtml(
  html: string,
  speechText: string,
  largerPublicFragments: readonly string[],
): boolean {
  let redacted = html
  for (const fragment of [...new Set(largerPublicFragments)].sort((left, right) => right.length - left.length)) {
    if (fragment.length <= speechText.length || !fragment.includes(speechText)) {
      throw new Error('Speech privacy helper received an invalid public fragment')
    }
    redacted = redacted.replaceAll(renderedHtmlText(fragment), '')
  }
  return redacted.includes(renderedHtmlText(speechText))
}
