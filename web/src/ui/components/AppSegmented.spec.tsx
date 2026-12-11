// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { renderWithProviders } from '@/ui/testing'

const haptics = vi.hoisted(() => ({ haptic: vi.fn() }))
vi.mock('@/native/haptics', () => haptics)

import { AppSegmented, AppSegmentedNav } from './AppSegmented'

const options = [
  { label: 'Kilograms', value: 'kg' },
  { label: 'Pounds', value: 'lbs' },
]

describe('AppSegmented', () => {
  beforeEach(() => haptics.haptic.mockReset())

  test('names the group it renders', () => {
    render(<AppSegmented label="Weight unit" options={options} value="kg" onChange={vi.fn()} />)

    expect(screen.getByRole('group', { name: 'Weight unit' })).toBeInTheDocument()
  })

  // aria-pressed, not just a class: the selected option has to be selected for
  // someone who cannot see which one is filled in.
  test('says which option is chosen', () => {
    render(<AppSegmented label="Weight unit" options={options} value="kg" onChange={vi.fn()} />)

    expect(screen.getByRole('button', { name: 'Kilograms' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('button', { name: 'Pounds' })).toHaveAttribute('aria-pressed', 'false')
  })

  test('reports the option that was chosen', async () => {
    const onChange = vi.fn()
    render(<AppSegmented label="Weight unit" options={options} value="kg" onChange={onChange} />)

    await userEvent.click(screen.getByRole('button', { name: 'Pounds' }))

    expect(onChange).toHaveBeenCalledWith('lbs')
  })

  test('does not change while it is busy', async () => {
    const onChange = vi.fn()
    render(
      <AppSegmented label="Weight unit" options={options} value="kg" onChange={onChange} busy />,
    )

    await userEvent.click(screen.getByRole('button', { name: 'Pounds' }))

    expect(onChange).not.toHaveBeenCalled()
  })

  test('ticks when a different option is chosen', async () => {
    render(<AppSegmented label="Weight unit" options={options} value="kg" onChange={vi.fn()} />)

    await userEvent.click(screen.getByRole('button', { name: 'Pounds' }))

    expect(haptics.haptic).toHaveBeenCalledExactlyOnceWith('selection')
  })

  test('stays still when the chosen option is pressed again', async () => {
    render(<AppSegmented label="Weight unit" options={options} value="kg" onChange={vi.fn()} />)

    await userEvent.click(screen.getByRole('button', { name: 'Kilograms' }))

    expect(haptics.haptic).not.toHaveBeenCalled()
  })
})

// jsdom lays nothing out. A 390px track whose options are 120px each puts the
// fourth past the far edge, which is the profile's Followers tab on a phone.
const optionWidth = 120
const trackWidth = 390

const layOut = () => {
  const scrollTo = vi.fn()
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const track = this.parentElement
    const index = track ? Array.from(track.children).indexOf(this) : -1
    const left = this.matches('button, a') ? index * optionWidth : 0
    const width = this.matches('button, a') ? optionWidth : trackWidth
    return { left, right: left + width, top: 0, bottom: 44, width, height: 44 } as DOMRect
  })
  Element.prototype.scrollTo = scrollTo
  return scrollTo
}

const reducedMotion = (matches: boolean) =>
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockReturnValue({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  )

const wide = [
  { label: 'Workouts', value: 'workouts' },
  { label: 'Personal bests', value: 'bests' },
  { label: 'Follows', value: 'follows' },
  { label: 'Followers', value: 'followers' },
]

describe('a selected option past the edge', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    Reflect.deleteProperty(Element.prototype, 'scrollTo')
  })

  // Scrolls the row rather than calling scrollIntoView, which would also move
  // the page to a control sitting below the fold.
  test('is scrolled into view on mount', () => {
    const scrollTo = layOut()

    render(<AppSegmented label="Sections" options={wide} value="followers" onChange={vi.fn()} />)

    expect(scrollTo).toHaveBeenLastCalledWith({
      left: 4 * optionWidth - trackWidth,
      behavior: 'smooth',
    })
  })

  test('is scrolled into view when the choice changes', () => {
    const scrollTo = layOut()
    const { rerender } = render(
      <AppSegmented label="Sections" options={wide} value="workouts" onChange={vi.fn()} />,
    )
    expect(scrollTo).not.toHaveBeenCalled()

    rerender(<AppSegmented label="Sections" options={wide} value="followers" onChange={vi.fn()} />)

    expect(scrollTo).toHaveBeenLastCalledWith({
      left: 4 * optionWidth - trackWidth,
      behavior: 'smooth',
    })
  })

  test('jumps rather than glides for a reader who asked for less motion', () => {
    reducedMotion(true)
    const scrollTo = layOut()

    render(<AppSegmented label="Sections" options={wide} value="followers" onChange={vi.fn()} />)

    expect(scrollTo).toHaveBeenLastCalledWith({
      left: 4 * optionWidth - trackWidth,
      behavior: 'auto',
    })
  })

  test('is left alone when it is already in view', () => {
    const scrollTo = layOut()

    render(<AppSegmented label="Sections" options={wide} value="bests" onChange={vi.fn()} />)

    expect(scrollTo).not.toHaveBeenCalled()
  })

  test('is scrolled back into view when it sits before the near edge', () => {
    const scrollTo = layOut()
    const { container, rerender } = render(
      <AppSegmented label="Sections" options={wide} value="followers" onChange={vi.fn()} />,
    )
    const track = container.firstElementChild as HTMLElement
    // Scrolled 200px along, every option starts 200px further left.
    Object.defineProperty(track, 'scrollLeft', { configurable: true, value: 200 })
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
      const index = Array.from(track.children).indexOf(this)
      const left = this === track ? 0 : index * optionWidth - 200
      const width = this === track ? trackWidth : optionWidth
      return { left, right: left + width, top: 0, bottom: 44, width, height: 44 } as DOMRect
    })

    rerender(<AppSegmented label="Sections" options={wide} value="workouts" onChange={vi.fn()} />)

    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: 'smooth' })
  })

  test('is scrolled into view for the page a routed tab is on', () => {
    const scrollTo = layOut()
    const links = wide.map(({ label, value }) => ({ label, to: `/users/1/${value}` }))

    renderWithProviders(<AppSegmentedNav label="Profile sections" links={links} />, {
      route: '/users/1/followers',
    })

    expect(screen.getByRole('link', { name: 'Followers' })).toHaveAttribute('aria-current', 'page')
    expect(scrollTo).toHaveBeenLastCalledWith({
      left: 4 * optionWidth - trackWidth,
      behavior: 'smooth',
    })
  })
})
