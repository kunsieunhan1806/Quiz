import { resolve } from 'node:path'
import { validateCourseRoot } from './loader.js'

const root = process.argv[2]
if (!root) {
  console.error('Usage: tsx packages/course-content/src/cli.ts <course-root>')
  process.exitCode = 1
} else {
  try {
    console.log(JSON.stringify(await validateCourseRoot(resolve(root))))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
