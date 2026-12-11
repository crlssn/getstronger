// @vitest-environment node

import { ESLint } from 'eslint'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

// A bare absolute href inside the native app navigates the WebView itself away
// from the app, with no way back. The lint rule is what keeps every one of them
// going through <AppExternalLink>; these fixtures prove it fires.
const eslint = new ESLint({
  cwd: fileURLToPath(new URL('../..', import.meta.url)),
  // The type-aware rules need a program that knows the fixture's path; the
  // rule under test is syntactic, so it runs alone and without one.
  overrideConfig: { languageOptions: { parserOptions: { projectService: false } } },
  ruleFilter: ({ ruleId }) => ruleId === 'no-restricted-syntax',
})

const externalHrefErrors = async (filePath: string, source: string) => {
  const [result] = await eslint.lintText(source, { filePath })
  return result.messages.filter((message) => message.message.startsWith('An absolute href'))
}

describe('the external link rule', () => {
  test.each([
    ['a screen', 'src/ui/Screen.tsx', '<a href="https://example.com">x</a>'],
    ['a mail address', 'src/ui/Screen.tsx', '<a href="mailto:privacy@example.com">x</a>'],
    ['a phone number', 'src/ui/Screen.tsx', '<a href="tel:+46700000000">x</a>'],
    ['a protocol-relative URL', 'src/ui/Screen.tsx', '<a href="//example.com">x</a>'],
    ['an expression', 'src/ui/Screen.tsx', '<a href={"https://example.com"}>x</a>'],
    ['a template', 'src/ui/Screen.tsx', '<a href={`https://${host}/x`}>x</a>'],
    ['another component', 'src/ui/components/AppOther.tsx', '<a href="https://example.com">x</a>'],
    ['code outside ui', 'src/native/thing.tsx', '<a href="https://example.com">x</a>'],
  ])('rejects a bare absolute href in %s', async (_case, filePath, jsx) => {
    const source = `const host = 'example.com'\nexport const X = () => ${jsx}\n`

    expect(await externalHrefErrors(filePath, source)).toHaveLength(1)
  })

  test.each([
    ['a path inside the app', 'src/ui/components/AppOther.tsx', '<a href="/forgot">x</a>'],
    [
      'the component itself on a screen',
      'src/ui/Screen.tsx',
      '<AppExternalLink href={`mailto:${email}`}>x</AppExternalLink>',
    ],
    [
      'the component that owns them',
      'src/ui/components/AppExternalLink.tsx',
      '<a href="https://example.com">x</a>',
    ],
  ])('allows %s', async (_case, filePath, jsx) => {
    const source = `export const X = () => ${jsx}\n`

    expect(await externalHrefErrors(filePath, source)).toEqual([])
  })
})
