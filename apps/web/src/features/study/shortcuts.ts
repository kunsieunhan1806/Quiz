export type StudyShortcut =
  | 'flip'
  | 'speak'
  | 'rate-again'
  | 'rate-hard'
  | 'rate-good'
  | 'rate-easy'

export type StudyShortcutState = {
  revealed: boolean
  pending: boolean
}

const interactiveSelector = [
  'input',
  'textarea',
  'select',
  'button',
  'a',
  '[contenteditable]:not([contenteditable="false"])',
].join(',')

export function isInteractiveTarget(target: EventTarget | null): boolean {
  const element = target instanceof Element
    ? target
    : target instanceof Node
      ? target.parentElement
      : null
  return Boolean(element?.closest(interactiveSelector))
}

export function handleStudyShortcut(event: KeyboardEvent, state: StudyShortcutState): StudyShortcut | null {
  if (
    event.defaultPrevented
    || event.repeat
    || event.isComposing
    || event.altKey
    || event.ctrlKey
    || event.metaKey
    || event.shiftKey
    || isInteractiveTarget(event.target)
  ) return null

  let action: StudyShortcut | null = null
  if (event.key === ' ') action = 'flip'
  else if (event.key.toLowerCase() === 'r') action = 'speak'
  else if (state.revealed && !state.pending) {
    if (event.key === '1') action = 'rate-again'
    else if (event.key === '2') action = 'rate-hard'
    else if (event.key === '3') action = 'rate-good'
    else if (event.key === '4') action = 'rate-easy'
  }

  if (!action) return null
  event.preventDefault()
  return action
}
