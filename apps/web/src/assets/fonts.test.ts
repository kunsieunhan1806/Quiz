import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('application typography', () => {
  it('uses only bundled Be Vietnam Pro application fonts', async () => {
    const css = await readFile(resolve(process.cwd(), 'src/assets/fonts.css'), 'utf8')
    const landingPage = await readFile(resolve(process.cwd(), 'src/pages/LandingPage.vue'), 'utf8')
    const studyCard = await readFile(resolve(process.cwd(), 'src/features/study/components/StudyCard.vue'), 'utf8')
    const packageJson = JSON.parse(await readFile(resolve(process.cwd(), 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }

    expect(css).toContain("@fontsource/be-vietnam-pro/400.css")
    expect(css).toContain("@fontsource/be-vietnam-pro/600.css")
    expect(css).toContain("@fontsource/be-vietnam-pro/700.css")
    expect(css).toContain("--hz-font-heading: 'Be Vietnam Pro', system-ui, sans-serif")
    expect(css).toContain("--hz-font-body: 'Be Vietnam Pro', system-ui, sans-serif")
    expect(css).not.toMatch(/caprasimo|figtree/i)
    expect(packageJson.dependencies['@fontsource/be-vietnam-pro']).toBe('^5.3.0')
    expect(packageJson.dependencies).not.toHaveProperty('@fontsource/caprasimo')
    expect(packageJson.dependencies).not.toHaveProperty('@fontsource/figtree')
    expect(landingPage).toContain('h1, h2 { font-family: var(--hz-font-heading); font-weight: 700; }')
    expect(studyCard).toContain(".study-card__meaning { max-width: 28ch; font-family: var(--hz-font-heading); font-size: clamp(2rem, 6vw, 3.5rem); font-weight: 700; line-height: 1.15; }")
  })
})
