import { execFileSync } from 'node:child_process'

export default function globalTeardown(): void {
  execFileSync('docker', [
    'compose',
    '--project-name', 'hanzi-e2e',
    '--file', 'compose.test.yaml',
    'down', '--volumes', '--remove-orphans',
  ], { cwd: process.cwd(), stdio: 'inherit' })
}
