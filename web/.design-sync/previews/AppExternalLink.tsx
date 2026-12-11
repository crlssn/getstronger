import { AppExternalLink } from 'getstronger-ds'

// The link is previewed inside the sentence that names it, which is the only
// place the app puts one.
export const InASentence = () => (
  <p style={{ fontSize: 14, maxWidth: 320, padding: 20 }}>
    Ask for a copy of your data at{' '}
    <AppExternalLink href="mailto:privacy@getstronger.studio">
      privacy@getstronger.studio
    </AppExternalLink>
    .
  </p>
)
