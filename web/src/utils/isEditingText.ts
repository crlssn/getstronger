/** Input types that take no typing, so having one focused risks no text. */
const textless = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
])

/** Whether a field that takes typing has the focus. */
export const isEditingText = (): boolean => {
  const focused = document.activeElement
  if (focused instanceof HTMLInputElement) return !textless.has(focused.type)
  return focused instanceof HTMLTextAreaElement
}
