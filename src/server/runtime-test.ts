import type { RuntimeTestResult } from '../shared/types'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { errorMessage, ReceiverError } from './errors'
import { resolveExecutable } from './paths'

const execFileAsync = promisify(execFile)

export async function testYtDlpRuntime(input: string, baseDir: string): Promise<RuntimeTestResult> {
  const resolvedPath = await resolveExecutable(input, baseDir)
  try {
    const { stdout, stderr } = await execFileAsync(resolvedPath, ['--ignore-config', '--version'], {
      cwd: baseDir,
      timeout: 10000,
      windowsHide: true,
      maxBuffer: 64 * 1024,
    })
    const version = (stdout || stderr).trim().split(/\r?\n/)[0]?.trim()
    if (!version) throw new Error('yt-dlp 没有输出版本号')
    return { version, path: input, resolvedPath }
  }
  catch (error) {
    throw new ReceiverError('RUNTIME_TEST_FAILED', `yt-dlp 测试失败：${errorMessage(error)}`, 400)
  }
}
