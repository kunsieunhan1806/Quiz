import { resolve } from 'node:path'
import { assertPlaywrightOutputSafe } from './output-safety.js'

assertPlaywrightOutputSafe(resolve('.'))
