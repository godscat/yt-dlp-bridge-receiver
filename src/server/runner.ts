import type { ChildProcess } from 'node:child_process'
import type { TaskRecord } from './db'
import { spawn } from 'node:child_process'

export interface YtDlpRunOptions {
  executable: string
  args: string[]
  cwd: string
  onSpawn?: (child: ChildProcess) => void
  onLine: (line: string) => void
}

export interface YtDlpRunResult {
  exitCode: number | null
  signal: NodeJS.Signals | null
  spawnError: Error | null
}

type ArgsTask = Pick<TaskRecord, 'url' | 'downloadDirectory' | 'filenameTemplate' | 'referer' | 'extraArgs'>

export function buildYtDlpArgs(task: ArgsTask, cookieFile: string | null): string[] {
  // Windows yt-dlp may print non-ASCII paths in the console code page even with
  // PYTHONIOENCODING set; force UTF-8 so logs and output paths decode correctly.
  const args = ['--ignore-config', '--newline', '--no-playlist', '--encoding', 'utf-8']
  args.push('-P', task.downloadDirectory)
  args.push('-o', task.filenameTemplate)
  if (cookieFile) args.push('--cookies', cookieFile)
  if (task.referer) args.push('--referer', task.referer)
  args.push(...task.extraArgs)
  args.push(task.url)
  return args
}

function createLineReader(onLine: (line: string) => void): { push: (chunk: string) => void, flush: () => void } {
  let buffer = ''
  const emit = (line: string) => onLine(line.replace(/\r$/, ''))

  return {
    push(chunk: string) {
      buffer += chunk
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        emit(buffer.slice(0, index))
        buffer = buffer.slice(index + 1)
        index = buffer.indexOf('\n')
      }
      if (buffer.length > 1024 * 1024) {
        emit(buffer)
        buffer = ''
      }
    },
    flush() {
      if (!buffer) return
      emit(buffer)
      buffer = ''
    },
  }
}

export function runYtDlp(options: YtDlpRunOptions): Promise<YtDlpRunResult> {
  return new Promise((resolve) => {
    let child: ChildProcess
    try {
      child = spawn(options.executable, options.args, {
        cwd: options.cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      })
    }
    catch (error) {
      resolve({ exitCode: null, signal: null, spawnError: error instanceof Error ? error : new Error(String(error)) })
      return
    }

    let settled = false
    let spawnError: Error | null = null
    const finish = (result: YtDlpRunResult) => {
      if (settled) return
      settled = true
      resolve(result)
    }

    const stdoutLines = createLineReader(options.onLine)
    const stderrLines = createLineReader(options.onLine)
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => stdoutLines.push(chunk))
    child.stderr?.on('data', (chunk: string) => stderrLines.push(chunk))
    child.on('error', (error) => {
      spawnError = error
      stdoutLines.flush()
      stderrLines.flush()
      finish({ exitCode: null, signal: null, spawnError: error })
    })
    child.on('close', (code, signal) => {
      stdoutLines.flush()
      stderrLines.flush()
      finish({ exitCode: code, signal, spawnError })
    })

    try {
      options.onSpawn?.(child)
    }
    catch {
      // 回调失败不影响进程运行
    }
  })
}

export function terminateProcess(child: ChildProcess): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    }
    catch {
      child.kill()
    }
    return
  }

  if (child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }, 5000)
  timer.unref()
}

export function parseProgressLine(line: string): number | null {
  const match = /\[download\]\s+(\d+(?:\.\d+)?)%/.exec(line)
  if (!match?.[1]) return null
  const value = Number.parseFloat(match[1])
  if (!Number.isFinite(value)) return null
  return Math.min(100, Math.max(0, value))
}

export function parseOutputPath(line: string): string | null {
  const destination = /^\[download\] Destination: (.+)$/.exec(line)
  if (destination?.[1]) return destination[1].trim()
  const merger = /^\[Merger\] Merging formats into "(.+)"$/.exec(line)
  if (merger?.[1]) return merger[1].trim()
  const move = /^\[MoveFiles\] Moving file ".+?" to "(.+)"$/.exec(line)
  if (move?.[1]) return move[1].trim()
  const downloaded = /^\[download\] (.+) has already been downloaded$/.exec(line)
  if (downloaded?.[1]) return downloaded[1].trim()
  return null
}
