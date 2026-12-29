// @vitest-environment jsdom

import { afterEach, describe, expect, test } from 'vitest'

import { isEditingText } from './isEditingText'

const focus = (html: string) => {
  document.body.innerHTML = html
  ;(document.body.firstElementChild as HTMLElement).focus()
}

describe('isEditingText', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  test.each([
    ['<input>', true],
    ['<input type="search">', true],
    ['<input type="number">', true],
    ['<textarea></textarea>', true],
    ['<input type="checkbox">', false],
    ['<input type="range">', false],
    ['<button></button>', false],
  ])('reads %s as %s', (html, expected) => {
    focus(html)

    expect(isEditingText()).toBe(expected)
  })

  test('is false while nothing has the focus', () => {
    expect(isEditingText()).toBe(false)
  })
})
