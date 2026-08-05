import { buildApp } from './app.js'
import { loadEnv } from './config/env.js'

const env = loadEnv()
const app = await buildApp({ jwtAccessSecret: env.jwtAccessSecret, nodeEnv: env.nodeEnv })

await app.listen({ host: '0.0.0.0', port: env.port })
