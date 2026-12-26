import type { FastifyInstance } from 'fastify'
import type { ReceiverContext } from '../context'
import { DEFAULT_SERVICE_NAME, PROTOCOL_VERSION } from '../../shared/types'
import { authenticateClient, hashToken, isValidTokenFormat } from '../auth'
import { normalizeSenderCookies } from '../cookies'
import { ReceiverError } from '../errors'
import { isRecord, isValidClientId, parseBearerToken, requireRecordBody, sanitizeClientName } from '../validation'

const PAIR_BODY_LIMIT = 16 * 1024

export function registerSubmitRoutes(app: FastifyInstance, context: ReceiverContext): void {
  app.get('/api/v1/health', async () => ({
    ok: true,
    protocolVersion: PROTOCOL_VERSION,
    service: DEFAULT_SERVICE_NAME,
  }))

  app.post('/api/v1/pair', { bodyLimit: PAIR_BODY_LIMIT }, async (request) => {
    const body = requireRecordBody(request.body)
    if (body.protocolVersion !== PROTOCOL_VERSION) {
      throw new ReceiverError('UNSUPPORTED_PROTOCOL_VERSION', `不支持的协议版本，当前为 ${PROTOCOL_VERSION}`, 400)
    }

    const code = body.code
    if (typeof code !== 'string') throw new ReceiverError('INVALID_REQUEST', 'code 必须是字符串', 400)
    const token = body.token
    if (typeof token !== 'string' || !isValidTokenFormat(token)) {
      throw new ReceiverError('INVALID_REQUEST', 'token 格式不正确，需要 64 位十六进制字符串', 400)
    }
    const client = body.client
    if (!isRecord(client) || !isValidClientId(client.id)) {
      throw new ReceiverError('INVALID_REQUEST', 'client.id 无效', 400)
    }
    const clientName = sanitizeClientName(client.name)

    const verification = context.pairing.verify(code)
    if (!verification.ok) {
      throw new ReceiverError(verification.code, verification.message, verification.status)
    }

    context.db.upsertClient({
      id: client.id,
      name: clientName,
      tokenHash: hashToken(token),
      pairedAt: new Date().toISOString(),
    })
    context.pairing.consume()
    return { ok: true, message: '配对成功' }
  })

  app.post('/api/v1/submit', async (request) => {
    const body = requireRecordBody(request.body)
    if (body.protocolVersion !== PROTOCOL_VERSION) {
      throw new ReceiverError('UNSUPPORTED_PROTOCOL_VERSION', `不支持的协议版本，当前为 ${PROTOCOL_VERSION}`, 400)
    }
    const clientId = body.clientId
    if (!isValidClientId(clientId)) {
      throw new ReceiverError('INVALID_REQUEST', 'clientId 无效', 400)
    }

    const token = parseBearerToken(request.headers.authorization)
    if (!token || !isValidTokenFormat(token)) {
      throw new ReceiverError('UNAUTHORIZED', '配对已失效，请重新配对', 401)
    }
    const client = authenticateClient(context.db, clientId, token, new Date().toISOString())
    if (!client) {
      throw new ReceiverError('UNAUTHORIZED', '配对已失效，请重新配对', 401)
    }

    const { cookies } = normalizeSenderCookies(body.cookies)
    const task = await context.taskService.enqueue({
      url: body.url,
      pageUrl: body.pageUrl,
      title: body.title,
      clientId,
      source: 'sender',
      cookies,
    })
    return {
      ok: true,
      taskId: task.id,
      message: '已加入下载队列',
    }
  })
}
