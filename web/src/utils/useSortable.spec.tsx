// @vitest-environment jsdom

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const { create, destroy } = vi.hoisted(() => ({ create: vi.fn(), destroy: vi.fn() }))

// SortableJS needs real drag events; what this hook owns is the wiring, so the
// library is stood in for and its callback invoked directly.
vi.mock('sortablejs', () => ({ default: { create } }))

import { useSortable } from './useSortable'

const List = ({ onReorder, enabled = true }: { onReorder: () => void; enabled?: boolean }) => {
  const list = useSortable<HTMLUListElement>({ onReorder }, enabled)

  return (
    <ul ref={list} data-testid="list">
      <li>one</li>
    </ul>
  )
}

const reorder = (from: number, to: number) => {
  const options = create.mock.calls.at(-1)?.[1] as {
    onUpdate: (event: { oldIndex?: number; newIndex?: number }) => void
  }
  options.onUpdate({ oldIndex: from, newIndex: to })
}

describe('useSortable', () => {
  beforeEach(() => {
    create.mockReset()
    destroy.mockReset()
    create.mockReturnValue({ destroy })
  })

  test('makes the element it is given draggable', () => {
    render(<List onReorder={vi.fn()} />)

    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0]?.[0]).toBe(screen.getByTestId('list'))
  })

  test('reports where an item was dropped', () => {
    const onReorder = vi.fn()
    render(<List onReorder={onReorder} />)

    reorder(2, 0)

    expect(onReorder).toHaveBeenCalledWith(2, 0)
  })

  // A caller usually passes an inline function; depending on it would tear the
  // list down and rebuild it on every render.
  test('follows the latest callback without rebuilding', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { rerender } = render(<List onReorder={first} />)

    rerender(<List onReorder={second} />)
    reorder(1, 0)

    expect(create).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledWith(1, 0)
  })

  // Moving a row between blocks goes through onEnd, not onUpdate: SortableJS
  // has already re-parented the row by then, and React expects it back home.
  describe('a drop into another list', () => {
    const BlockList = ({ onMoveBetween }: { onMoveBetween: (move: unknown) => void }) => {
      const list = useSortable<HTMLUListElement>({ onReorder: vi.fn(), onMoveBetween })

      return (
        <ul ref={list} data-testid="from">
          {['one', 'two', 'three'].map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      )
    }

    // Stands in for SortableJS: moves the row into `to` the way a drag does,
    // then reports the drop.
    const drop = (from: HTMLElement, to: HTMLElement, oldIndex: number, newIndex: number) => {
      const options = create.mock.calls.at(-1)?.[1] as {
        onEnd: (event: {
          from: HTMLElement
          to: HTMLElement
          item: Element
          oldIndex?: number
          newIndex?: number
        }) => void
      }
      const item = from.children[oldIndex]
      if (!item) throw new Error(`no row at ${oldIndex}`)
      to.insertBefore(item, to.children[newIndex] ?? null)
      options.onEnd({ from, to, item, oldIndex, newIndex })
      return item
    }

    test('reports the move with both lists and both positions', () => {
      const onMoveBetween = vi.fn()
      render(<BlockList onMoveBetween={onMoveBetween} />)
      const from = screen.getByTestId('from')
      const to = document.createElement('ul')
      to.append(document.createElement('li'))

      drop(from, to, 1, 0)

      expect(onMoveBetween).toHaveBeenCalledWith({ from, fromIndex: 1, to, toIndex: 0 })
    })

    // React renders both lists from state, and would look for the row where
    // SortableJS left it.
    test('puts the row back where it came from before reporting', () => {
      render(<BlockList onMoveBetween={vi.fn()} />)
      const from = screen.getByTestId('from')
      const to = document.createElement('ul')

      const item = drop(from, to, 1, 0)

      expect(to.children).toHaveLength(0)
      expect(from.children[1]).toBe(item)
      expect([...from.children].map((row) => row.textContent)).toEqual(['one', 'two', 'three'])
    })

    test('ignores a drop back into the same list', () => {
      const onMoveBetween = vi.fn()
      render(<BlockList onMoveBetween={onMoveBetween} />)
      const from = screen.getByTestId('from')

      drop(from, from, 0, 2)

      expect(onMoveBetween).not.toHaveBeenCalled()
    })
  })

  test('does nothing while disabled', () => {
    render(<List onReorder={vi.fn()} enabled={false} />)

    expect(create).not.toHaveBeenCalled()
  })

  // The handle is the only reordering affordance in the app, so it has to be
  // one a keyboard can use: two screens offered up/down buttons instead, which
  // was a second way to do one thing.
  describe('the arrow keys', () => {
    const KeyboardList = ({ onReorder }: { onReorder: (from: number, to: number) => void }) => {
      const list = useSortable<HTMLUListElement>({ handle: '.handle', onReorder })

      return (
        <ul ref={list} data-testid="list">
          {['one', 'two', 'three'].map((name) => (
            <li key={name}>
              <button type="button" className="handle">
                Reorder {name}
              </button>
            </li>
          ))}
        </ul>
      )
    }

    test('moves the row whose handle has focus', async () => {
      const onReorder = vi.fn()
      render(<KeyboardList onReorder={onReorder} />)

      screen.getByRole('button', { name: 'Reorder two' }).focus()
      await userEvent.keyboard('{ArrowUp}')

      expect(onReorder).toHaveBeenCalledWith(1, 0)
    })

    test('will not move the first row up or the last row down', async () => {
      const onReorder = vi.fn()
      render(<KeyboardList onReorder={onReorder} />)

      screen.getByRole('button', { name: 'Reorder one' }).focus()
      await userEvent.keyboard('{ArrowUp}')
      screen.getByRole('button', { name: 'Reorder three' }).focus()
      await userEvent.keyboard('{ArrowDown}')

      expect(onReorder).not.toHaveBeenCalled()
    })

    // The rest of the row is still a row: a chip or a field in it keeps its
    // own arrow-key behaviour.
    test('ignores an arrow pressed anywhere but the handle', async () => {
      const onReorder = vi.fn()
      render(<KeyboardList onReorder={onReorder} />)

      screen.getByTestId('list').focus()
      await userEvent.keyboard('{ArrowDown}')

      expect(onReorder).not.toHaveBeenCalled()
    })
  })

  test('lets go of the element when it unmounts', () => {
    const { unmount } = render(<List onReorder={vi.fn()} />)

    unmount()

    expect(destroy).toHaveBeenCalledTimes(1)
  })
})
