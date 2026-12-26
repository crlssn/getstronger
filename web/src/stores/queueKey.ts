import type { DescMethodUnary } from '@bufbuild/protobuf'

/**
 * Names a method the way a queued entry records it.
 *
 * Kept out of the queue's own module, which sits in an import cycle with the
 * requests: a key is read while modules load, when the queue may not have.
 */
export const queueKey = (method: DescMethodUnary) => `${method.parent.typeName}.${method.name}`
