import type { MouseEvent, ReactNode } from 'react'

import { openExternalNatively } from '@/native/externalLink'
import { cn } from '@/ui/cn'
import styles from './AppExternalLink.module.css'

/** The schemes a link may leave the app by. */
type ExternalHref = `https://${string}` | `http://${string}` | `mailto:${string}` | `tel:${string}`

interface Props {
  href: ExternalHref
  children: ReactNode
  className?: string
}

/**
 * A link that leaves the app.
 *
 * Inside the native shell a bare anchor would navigate the WebView itself away
 * with no way back, so the click goes to an in-app browser or the app that
 * owns the scheme instead.
 */
export const AppExternalLink = ({ href, children, className }: Props) => {
  const web = /^https?:/i.test(href)

  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (openExternalNatively(href)) event.preventDefault()
  }

  return (
    <a
      href={href}
      // A mail or phone scheme hands off to another app; a new tab would be
      // left blank behind it.
      target={web ? '_blank' : undefined}
      rel="noreferrer"
      className={cn(styles.link, className)}
      onClick={open}
    >
      {children}
    </a>
  )
}
