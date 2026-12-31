import type { FastifyReply, FastifyRequest } from 'fastify'
import type { TaskRecord } from './db'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { ReceiverError } from './errors'

const INLINE_MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.aac': 'audio/aac',
  '.avif': 'image/avif',
  '.avi': 'video/x-msvideo',
  '.bmp': 'image/bmp',
  '.flac': 'audio/flac',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.m4a': 'audio/mp4',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.oga': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.ogv': 'video/ogg',
  '.opus': 'audio/opus',
  '.png': 'image/png',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
}

interface ByteRange {
  start: number
  end: number
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, character =>
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
}

function asciiFallback(value: string): string {
  return value.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'download'
}

function contentDisposition(type: 'inline' | 'attachment', filePath: string): string {
  const name = path.basename(filePath)
  return `${type}; filename="${asciiFallback(name)}"; filename*=UTF-8''${encodeRfc5987(name)}`
}

function parseByteRange(header: string, size: number): ByteRange | 'invalid' | null {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
  if (!match) return 'invalid'

  const startText = match[1] ?? ''
  const endText = match[2] ?? ''
  if ((!startText && !endText) || size === 0) return 'invalid'

  if (!startText) {
    const suffix = Number(endText)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid'
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }

  const start = Number(startText)
  if (!Number.isSafeInteger(start) || start >= size) return 'invalid'
  if (!endText) return { start, end: size - 1 }

  const end = Number(endText)
  if (!Number.isSafeInteger(end) || end < start) return 'invalid'
  return { start, end: Math.min(end, size - 1) }
}

export async function sendTaskFile(
  task: TaskRecord,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply> {
  if (task.status !== 'succeeded' || !task.outputPath) {
    throw new ReceiverError('TASK_FILE_UNAVAILABLE', '只有已完成且有输出文件的任务可以查看文件', 409)
  }

  let size: number
  try {
    const info = await stat(task.outputPath)
    if (!info.isFile()) throw new Error('not a regular file')
    size = info.size
  }
  catch {
    throw new ReceiverError('TASK_FILE_NOT_FOUND', '输出文件不存在或不是普通文件', 404)
  }

  const range = parseByteRange(request.headers.range ?? '', size)
  reply.header('Accept-Ranges', 'bytes')
  if (range === 'invalid') {
    reply.header('Content-Range', `bytes */${size}`)
    throw new ReceiverError('RANGE_NOT_SATISFIABLE', 'Range 请求头无效', 416)
  }

  const mediaType = INLINE_MEDIA_TYPES[path.extname(task.outputPath).toLowerCase()]
  const inline = mediaType !== undefined
  reply.header('Content-Type', mediaType ?? 'application/octet-stream')
  reply.header('Content-Disposition', contentDisposition(inline ? 'inline' : 'attachment', task.outputPath))

  if (!range) {
    reply.header('Content-Length', String(size))
    return reply.code(200).send(createReadStream(task.outputPath))
  }

  reply.header('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
  reply.header('Content-Length', String(range.end - range.start + 1))
  return reply.code(206).send(createReadStream(task.outputPath, range))
}
