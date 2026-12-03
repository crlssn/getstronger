import { Link, Outlet, useLocation } from 'react-router-dom'

import { brandNameParts, brandSlogan } from '@/brand'
import { AppScreenTransition } from '@/ui/shell/AppScreenTransition'
import styles from './GuestView.module.css'

/** The shell a signed-out visitor sees: the brand, and one narrow column. */
export const GuestView = () => {
  const { pathname } = useLocation()

  return (
    <div className={styles.guestShell}>
      <header className={styles.guestHeader}>
        <Link to="/login" className={styles.guestBrand}>
          <span className={styles.guestBrandMark}>
            <img src="/favicon.png" alt="" />
          </span>
          <span className={styles.guestBrandCopy}>
            <strong>
              <span>{brandNameParts[0]}</span>
              {brandNameParts[1]}
            </strong>
            <span>{brandSlogan}</span>
          </span>
        </Link>
      </header>

      <main className={styles.guestMain}>
        <AppScreenTransition transitionKey={pathname}>
          <Outlet />
        </AppScreenTransition>
      </main>
    </div>
  )
}
