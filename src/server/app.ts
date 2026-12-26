import type { FastifyInstance, FastifyServerOptions } from 'fastify'
import type { ReceiverContext } from './context'
import path from 'node:path'
import fastifyStatic from '@fastify/static'
import Fastify from 'fastify'
import { ReceiverError } from './errors'
import { fileExists } from './paths'
import { registerAdminRoutes } from './routes/admin'
import { registerSubmitRoutes } from './routes/submit'

export const MAX_SUBMIT_BODY_BYTES = 2 * 1024 * 1024
export const MAX_ADMIN_BODY_BYTES = 2 * 1024 * 1024

export interface AppBuildOptions {
  logger?: FastifyServerOptions['logger']
  webDir?: string
}

function installCommonHooks(app: FastifyInstance): void {
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Referrer-Policy', 'no-referrer')
    if (request.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store')
    return payload
  })
}

function installErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ReceiverError) {
      void reply.status(error.status).send({ ok: false, error: { code: error.code, message: error.message } })
      return
    }

    const fastifyError = error as { code?: string, statusCode?: number, message?: string }
    const code = fastifyError.code
    if (code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      void reply.status(413).send({ ok: false, error: { code: 'BODY_TOO_LARGE', message: '请求体过大' } })
      return
    }
    if (code === 'FST_ERR_CTP_INVALID_JSON_BODY') {
      void reply.status(400).send({ ok: false, error: { code: 'INVALID_JSON', message: '请求体不是有效的 JSON' } })
      return
    }
    if (code === 'FST_ERR_CTP_EMPTY_JSON_BODY') {
      void reply.status(400).send({ ok: false, error: { code: 'INVALID_REQUEST', message: '请求体不能为空' } })
      return
    }
    if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      void reply.status(415).send({ ok: false, error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: '请求必须使用 application/json' } })
      return
    }

    const status = typeof fastifyError.statusCode === 'number' && fastifyError.statusCode >= 400 && fastifyError.statusCode < 500
      ? fastifyError.statusCode
      : 500
    if (status >= 500) {
      request.log.error({ err: error }, '请求处理失败')
      void reply.status(500).send({ ok: false, error: { code: 'INTERNAL_ERROR', message: '接收端内部错误' } })
      return
    }
    void reply.status(status).send({
      ok: false,
      error: { code: code || 'BAD_REQUEST', message: fastifyError.message || '请求无效' },
    })
  })

  app.setNotFoundHandler((request, reply) => {
    void reply.status(404).send({ ok: false, error: { code: 'NOT_FOUND', message: '接口不存在' } })
  })
}

export async function buildSubmitApp(context: ReceiverContext, options: AppBuildOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: MAX_SUBMIT_BODY_BYTES,
  })
  installCommonHooks(app)
  installErrorHandling(app)
  registerSubmitRoutes(app, context)
  return app
}

export async function buildAdminApp(context: ReceiverContext, options: AppBuildOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: MAX_ADMIN_BODY_BYTES,
  })
  installCommonHooks(app)
  installErrorHandling(app)

  const webDir = options.webDir ? path.resolve(options.webDir) : ''
  if (webDir && await fileExists(path.join(webDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDir,
      prefix: '/',
      wildcard: false,
    })
  }
  else {
    app.get('/', async (request, reply) => {
      return reply.status(503).type('text/plain; charset=utf-8').send('Web UI 尚未构建，请先运行 pnpm build。')
    })
  }

  registerAdminRoutes(app, context)
  return app
}
