// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const bridge = vi.hoisted(() => ({
  native: false,
  rmdir: vi.fn(),
  share: vi.fn(),
  writeFile: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => bridge.native },
}))

vi.mock('@capacitor/filesystem', () => ({
  Directory: { Cache: 'CACHE' },
  Filesystem: { rmdir: bridge.rmdir, writeFile: bridge.writeFile },
}))

vi.mock('@capacitor/share', () => ({ Share: { share: bridge.share } }))

import { clearSavedFiles, saveFile } from './saveFile'

const file = {
  name: 'history.zip',
  type: 'application/zip',
  content: new TextEncoder().encode('sets'),
}

beforeEach(() => {
  bridge.native = false
  bridge.rmdir.mockReset().mockResolvedValue(undefined)
  bridge.share.mockReset().mockResolvedValue({})
  bridge.writeFile.mockReset().mockResolvedValue({ uri: 'file:///cache/exports/history.zip' })
})

describe('saveFile in a browser', () => {
  // jsdom has neither, and a click on a real anchor would try to navigate.
  const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:history')
  const revokeObjectURL = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    createObjectURL.mockClear()
    revokeObjectURL.mockClear()
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  test('downloads the file under its name without touching a plugin', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)

    await saveFile(file)

    const clicked = click.mock.contexts[0] as HTMLAnchorElement | undefined
    expect(clicked?.download).toBe('history.zip')
    expect(clicked?.href).toBe('blob:history')
    const blob = createObjectURL.mock.calls[0]?.[0]
    expect(blob?.type).toBe('application/zip')
    expect(blob?.size).toBe(file.content.length)
    expect(bridge.writeFile).not.toHaveBeenCalled()
    expect(bridge.share).not.toHaveBeenCalled()
  })

  // The browser reads the blob after the click returns.
  test('holds on to the content until the download has had time to start', async () => {
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)

    await saveFile(file)
    expect(revokeObjectURL).not.toHaveBeenCalled()

    vi.runAllTimers()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:history')
  })
})

describe('saveFile in the native app', () => {
  beforeEach(() => {
    bridge.native = true
  })

  test('hands the written file to the share sheet', async () => {
    await saveFile(file)

    expect(bridge.writeFile).toHaveBeenCalledWith({
      path: 'exports/history.zip',
      data: btoa('sets'),
      directory: 'CACHE',
      recursive: true,
    })
    expect(bridge.share).toHaveBeenCalledWith({ files: ['file:///cache/exports/history.zip'] })
  })

  test('takes a dismissed share sheet as an answer rather than a failure', async () => {
    bridge.share.mockRejectedValue(new Error('Share canceled'))

    await expect(saveFile(file)).resolves.toBeUndefined()
  })

  test('reports a file that could not be written or shared', async () => {
    bridge.share.mockRejectedValue(new Error('no activity'))
    await expect(saveFile(file)).rejects.toThrow('no activity')

    bridge.writeFile.mockRejectedValue(new Error('disk full'))
    await expect(saveFile(file)).rejects.toThrow('disk full')
  })
})

describe('clearSavedFiles', () => {
  test('has nothing to clear in a browser', async () => {
    await clearSavedFiles()

    expect(bridge.rmdir).not.toHaveBeenCalled()
  })

  test('removes what the share sheet was handed', async () => {
    bridge.native = true

    await clearSavedFiles()

    expect(bridge.rmdir).toHaveBeenCalledWith({
      path: 'exports',
      directory: 'CACHE',
      recursive: true,
    })
  })

  // Nothing exported means no directory, which the plugin reports as an error.
  test('is content when there is no directory to remove', async () => {
    bridge.native = true
    bridge.rmdir.mockRejectedValue(new Error('does not exist'))

    await expect(clearSavedFiles()).resolves.toBeUndefined()
  })
})
