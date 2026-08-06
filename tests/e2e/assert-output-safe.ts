import { resolve } from 'node:path'
import { assertNoTraceArtifacts } from './output-safety.js'

assertNoTraceArtifacts([
  resolve('test-results'),
  resolve('playwright-report'),
])
