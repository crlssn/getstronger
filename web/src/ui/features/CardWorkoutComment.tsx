import type { User } from '@/proto/api/v1/shared_pb'
import type { Timestamp } from '@bufbuild/protobuf/wkt'

import { Link } from 'react-router-dom'

import { formatTimestamp } from '@/utils/datetime'
import { handle, initials } from '@/utils/names'
import styles from './CardWorkoutComment.module.css'

interface Props {
  comment: string
  timestamp?: Timestamp
  user?: User
}

/** One comment on a workout: who wrote it, when, and what they said. */
export const CardWorkoutComment = ({ comment, timestamp, user }: Props) => (
    <article className={styles.commentRow}>
      {/* The handle beside it opens the same profile, so the avatar is a
          shortcut for a pointer and stays out of the way of everyone else. */}
      <Link
        to={`/users/${user?.id}`}
        className={styles.commentAvatar}
        aria-hidden="true"
        tabIndex={-1}
      >
        {/* The brand's own initials stand in for a name we were not given. */}
        {initials(user?.name) || 'GS'}
      </Link>
      <div className={styles.commentContent}>
        <div className={styles.commentMeta}>
          <Link to={`/users/${user?.id}`}>{handle(user?.username)}</Link>
          <time>{formatTimestamp(timestamp)}</time>
        </div>
        <p>{comment}</p>
      </div>
    </article>
  )
