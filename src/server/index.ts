import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import pkg from '../../package.json' with { type: 'json' }
import { buildAdminApp, buildSubmitApp } from './app'
import { ConfigStore } from './config'
import { createReceiverContext } from './context'
import { ReceiverDatabase } from './db'
import { errorMessage, ReceiverError } from './errors'
import { PairingManager } from './pairing'
import { createDataPaths, defaultDataDir, formatEndpoint } from './paths'

interface CliOptions {
  dataDir?: string
  help: boolean
  version: boolean
}

function parseCli(argv: string[]): CliOptions {
  const options: CliOptions = { help: false, version: false }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === undefined) continue
    if (arg === '--') continue
    if (arg === '--help' || arg === '-h') {
      options.help = true
    }
    else if (arg === '--version' || arg === '-v') {
      options.version = true
    }
    else if (arg === '--data-dir') {
      const value = argv[index + 1]
      if (!value) throw new ReceiverError('INVALID_ARGUMENT', '--data-dir 需要一个目录参数', 400)
      options.dataDir = value
      index++
    }
    else if (arg.startsWith('--data-dir=')) {
      const value = arg.slice('--data-dir='.length)
      if (!value) throw new ReceiverError('INVALID_ARGUMENT', '--data-dir 需要一个目录参数', 400)
      options.dataDir = value
    }
    else {
      throw new ReceiverError('INVALID_ARGUMENT', `未知参数：${arg}`, 400)
    }
  }
  return options
}

function helpText(): string {
  return [
    `yt-dlp Bridge Receiver ${pkg.version}`,
    '',
    '用法: node dist/server/index.js [--data-dir <目录>]',
    '',
    '选项:',
    '  --data-dir <目录>   配置、数据库和临时文件所在的目录',
    '                     默认使用系统应用数据目录（可用 YT_DLP_BRIDGE_DATA_DIR 覆盖）',
    '  -h, --help          显示帮助',
    '  -v, --version       显示版本号',
    '',
    '默认端口: 提交接口 127.0.0.1:17826，管理界面 127.0.0.1:17827',
  ].join('\n')
}

async function main(): Promise<void> {
  const cli = parseCli(process.argv.slice(2))
  if (cli.help) {
    console.log(helpText())
    return
  }
  if (cli.version) {
    console.log(pkg.version)
    return
  }

  const dataDir = cli.dataDir ? path.resolve(cli.dataDir) : defaultDataDir()
  const paths = createDataPaths(dataDir)
  const configStore = await ConfigStore.open(paths.configPath)
  const db = new ReceiverDatabase(paths.dbPath)
  const pairing = new PairingManager()
  const context = createReceiverContext({
    version: pkg.version,
    configStore,
    db,
    pairing,
    paths,
  })

  const logLevel = process.env.YT_DLP_BRIDGE_LOG_LEVEL?.trim() || 'info'
  const webDir = process.env.YT_DLP_BRIDGE_WEB_DIR?.trim()
    || path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..', 'web')

  const submitApp = await buildSubmitApp(context, { logger: { level: logLevel } })
  const adminApp = await buildAdminApp(context, { logger: { level: logLevel }, webDir })
  const config = configStore.current

  try {
    await submitApp.listen({ host: config.server.submitHost, port: config.server.submitPort })
    await adminApp.listen({ host: config.server.adminHost, port: config.server.adminPort })
  }
  catch (error) {
    await Promise.allSettled([submitApp.close(), adminApp.close()])
    db.close()
    throw error
  }

  await context.queue.start()

  console.log(`[yt-dlp-bridge] 提交接口: ${formatEndpoint(config.server.submitHost, config.server.submitPort)}`)
  console.log(`[yt-dlp-bridge] 管理界面: ${formatEndpoint(config.server.adminHost, config.server.adminPort)}`)
  console.log(`[yt-dlp-bridge] 数据目录: ${paths.dataDir}`)
  for (const warning of configStore.warnings) {
    console.warn(`[yt-dlp-bridge] 提示: ${warning}`)
  }

  let shuttingDown = false
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      process.exit(1)
    }
    shuttingDown = true
    console.log(`[yt-dlp-bridge] 收到 ${signal}，正在关闭...`)
    await context.queue.stop()
    await Promise.allSettled([submitApp.close(), adminApp.close()])
    db.close()
  }

  process.once('SIGINT', () => {
    void shutdown('SIGINT')
  })
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM')
  })
}

main().catch((error: unknown) => {
  console.error(`[yt-dlp-bridge] 启动失败：${errorMessage(error)}`)
  process.exitCode = 1
})
