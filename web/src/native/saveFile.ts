import { base64Encode } from '@bufbuild/protobuf/wire'
import { Capacitor } from '@capacitor/core'

interface SavedFile {
  name: string
  type: string
  content: Uint8Array
}

const directory = 'exports'

// Both platforms reject with this and no code when the sheet is dismissed.
const shareDismissed = 'Share canceled'

// The browser reads the blob after the click returns, and never says when.
const downloadStartMs = 60_000

/**
 * Hands the reader a file to keep: a download in a browser, the share sheet in
 * the native app, where a WebView ignores a download link.
 */
export const saveFile = async (file: SavedFile): Promise<void> => {
  if (!Capacitor.isNativePlatform()) {
    download(file)
    return
  }

  const [{ Directory, Filesystem }, { Share }] = await Promise.all([
    import('@capacitor/filesystem'),
    import('@capacitor/share'),
  ])
  // Android shares files from the cache directory and nowhere else.
  const { uri } = await Filesystem.writeFile({
    path: `${directory}/${file.name}`,
    data: base64Encode(file.content),
    directory: Directory.Cache,
    recursive: true,
  })

  try {
    await Share.share({ files: [uri] })
  } catch (error) {
    if (!(error instanceof Error) || error.message !== shareDismissed) throw error
  }
}

/** Removes the copies the share sheet was handed, which outlive the share. */
export const clearSavedFiles = async (): Promise<void> => {
  if (!Capacitor.isNativePlatform()) return

  const { Directory, Filesystem } = await import('@capacitor/filesystem')
  try {
    await Filesystem.rmdir({ path: directory, directory: Directory.Cache, recursive: true })
  } catch (error) {
    // Usually a directory nothing was ever exported into.
    console.debug('no saved files cleared', error)
  }
}

const download = ({ name, type, content }: SavedFile) => {
  const url = URL.createObjectURL(new Blob([new Uint8Array(content)], { type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), downloadStartMs)
}
