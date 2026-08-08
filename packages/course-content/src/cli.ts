import { resolve } from 'node:path'
import { validateCourseRoot, writeCourseContentAttestation } from './loader.js'

const args = process.argv.slice(2)
const root = args[0]
let sourceRoot: string | undefined
let writeAttestation = false
let invalidArguments = !root
for (let index = 1; index < args.length; index += 1) {
  if (args[index] === '--source-root' && args[index + 1]) {
    sourceRoot = args[index + 1]
    index += 1
  } else if (args[index] === '--write-attestation') {
    writeAttestation = true
  } else {
    invalidArguments = true
  }
}
if (invalidArguments || !root) {
  console.error('Usage: tsx packages/course-content/src/cli.ts <course-root> [--source-root <external-source-root>] [--write-attestation]')
  process.exitCode = 1
} else {
  try {
    const resolvedRoot = resolve(root)
    const report = await validateCourseRoot(resolvedRoot, sourceRoot ? { sourceRoot: resolve(sourceRoot) } : {})
    if (writeAttestation) await writeCourseContentAttestation(resolvedRoot, report.courseId)
    console.log(JSON.stringify(report))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
