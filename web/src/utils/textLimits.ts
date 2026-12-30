// The longest free text the API takes, so a field stops where the server would
// refuse. The spec reads the same limits off the schema.
export const maxNameLength = 100
export const maxNoteLength = 2000
// The composer's own limit, well inside the 1,000 the API takes.
export const maxCommentLength = 500

/** Counts code points, as the API does: an emoji is one, not the two `length` says. */
export const isNoteTooLong = (note: string): boolean => [...note].length > maxNoteLength
