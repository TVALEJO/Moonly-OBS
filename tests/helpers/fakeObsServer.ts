import { createHash, randomBytes } from 'node:crypto'
import { WebSocketServer, type WebSocket } from 'ws'

/**
 * Servidor obs-websocket v5 mínimo según protocol.md:
 * OpCode 0 Hello (con authentication {challenge,salt}), 1 Identify, 2 Identified,
 * 6 Request, 7 RequestResponse, 5 Event. Cierre 4009 si la autenticación falla.
 */
export interface FakeObs {
  port: number
  requests: { requestType: string; requestData?: any }[]
  handlers: Record<string, (data: any) => any>
  sendEvent(eventType: string, eventData: any): void
  close(): Promise<void>
}

const b64sha = (s: string) => createHash('sha256').update(s).digest('base64')

export async function startFakeObs(password: string, handlers: Record<string, (data: any) => any> = {}): Promise<FakeObs> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise<void>((r) => wss.once('listening', () => r()))
  const clients = new Set<WebSocket>()
  const fake: FakeObs = {
    port: (wss.address() as { port: number }).port,
    requests: [],
    handlers: {
      GetVersion: () => ({ obsVersion: '33.0.3', obsWebSocketVersion: '5.7.0', rpcVersion: 1, platform: 'macos', availableRequests: [] }),
      GetStats: () => ({ activeFps: 60, cpuUsage: 3.2, renderSkippedFrames: 0, renderTotalFrames: 1000, outputSkippedFrames: 0, outputTotalFrames: 1000 }),
      GetStreamStatus: () => ({ outputActive: false }),
      GetRecordStatus: () => ({ outputActive: false }),
      ...handlers
    },
    sendEvent(eventType, eventData) {
      for (const c of clients) c.send(JSON.stringify({ op: 5, d: { eventType, eventIntent: 1, eventData } }))
    },
    close: () =>
      new Promise((r) => {
        for (const c of clients) c.terminate()
        wss.close(() => r())
      })
  }
  wss.on('connection', (ws) => {
    clients.add(ws)
    ws.on('close', () => clients.delete(ws))
    const salt = randomBytes(16).toString('base64')
    const challenge = randomBytes(16).toString('base64')
    ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: '5.7.0', rpcVersion: 1, authentication: { challenge, salt } } }))
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw))
      if (msg.op === 1) {
        const expected = b64sha(b64sha(password + salt) + challenge)
        if (msg.d.authentication !== expected) return ws.close(4009, 'Authentication failed.')
        ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }))
      } else if (msg.op === 3) {
        // Reidentify (cambio de suscripciones, p. ej. medidores de volumen): OBS responde con Identified.
        ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }))
      } else if (msg.op === 6) {
        const { requestType, requestId, requestData } = msg.d
        fake.requests.push({ requestType, requestData })
        const h = fake.handlers[requestType]
        let status = { result: true, code: 100 }
        let responseData: any = undefined
        if (!h) status = { result: false, code: 204 } as any
        else {
          try {
            responseData = h(requestData)
          } catch (e) {
            status = { result: false, code: 600, comment: String((e as Error).message) } as any
          }
        }
        ws.send(JSON.stringify({ op: 7, d: { requestType, requestId, requestStatus: status, responseData } }))
      }
    })
  })
  return fake
}
