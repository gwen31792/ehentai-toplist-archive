// 采样期只告警。翻译库已超过 4 MiB，预览图只统计识别尺寸实际消费的数据块。
const warningBytes = {
  toplist: 1024 * 1024,
  gdata: 512 * 1024,
  translation: 6 * 1024 * 1024,
  preview: 256 * 1024,
}
const WARNING_MS = 20_000
type Resource = keyof typeof warningBytes

// Workers 的网络字节流支持复用缓冲区。普通 JS 流只支持默认 reader，读取开始后不再切换。
function textReader(body: ReadableStream<Uint8Array>) {
  try {
    return body.getReader({ mode: 'byob' })
  } catch (error) {
    if (!(error instanceof TypeError)) throw error
    return body.getReader()
  }
}

export class DownloadStats {
  status: number | null = null
  bytesRead = 0

  constructor(private readonly resource: Resource) {}

  // 首次达到阈值就告警，即使随后解析失败也能定位大响应。
  private add(bytes: number) {
    const threshold = warningBytes[this.resource]
    const previous = this.bytesRead
    this.bytesRead += bytes
    if (previous < threshold && this.bytesRead >= threshold) {
      console.warn({
        message: 'crawler.download.large',
        resource: this.resource,
        status: this.status,
        bytesRead: this.bytesRead,
        warningBytes: threshold,
      })
    }
  }

  readText(body: Response['body']) {
    return this.decode(body, text => text)
  }

  // 翻译库在解码结束时直接解析，避免把整份文本传给后续校验步骤，降低内存峰值。
  readJson(body: Response['body']): Promise<unknown> {
    return this.decode(body, JSON.parse)
  }

  // 逐块统计实际字节并连续解码 UTF-8，不额外拼出一份完整字节数组。
  private async decode<T>(body: Response['body'], parse: (text: string) => T) {
    if (!body) return parse('')
    const reader = textReader(body)
    const decoder = new TextDecoder()
    let buffer: ArrayBufferLike = new ArrayBuffer(64 * 1024)
    let text = ''
    try {
      while (true) {
        const { done, value }: ReadableStreamReadResult<Uint8Array> =
          reader instanceof ReadableStreamBYOBReader ? await reader.read(new Uint8Array(buffer)) : await reader.read()
        if (done) return parse(text + decoder.decode())
        this.add(value.byteLength)
        text += decoder.decode(value, { stream: true })
        // BYOB 读取会转移缓冲区所有权，下一次使用返回的缓冲区。
        buffer = value.buffer
      }
    } finally {
      reader.releaseLock()
    }
  }

  // 下游每次请求才取一块。尺寸探测提前结束时把取消传回原始响应。
  previewStream(body: ReadableStream<Uint8Array>) {
    const source = body.values()
    return new ReadableStream<Uint8Array>(
      {
        pull: async controller => {
          const { done, value } = await source.next()
          if (done) return controller.close()
          this.add(value.byteLength)
          controller.enqueue(value)
        },
        async cancel(reason) {
          await source.return?.(reason)
        },
      },
      { highWaterMark: 0 },
    )
  }
}

// 每次尝试单独计数。只记录解析结果数量，不把 URL、请求头、正文或异常内容写进统计。
export async function observeDownload<T>(
  resource: Resource,
  run: (stats: DownloadStats) => Promise<T>,
  count: (result: T) => number | null,
): Promise<T> {
  const started = Date.now()
  const stats = new DownloadStats(resource)
  let records: number | null = null
  try {
    const result = await run(stats)
    records = count(result)
    return result
  } finally {
    const elapsedMs = Date.now() - started
    const { status, bytesRead } = stats
    const sample = { message: 'crawler.download', resource, status, bytesRead, elapsedMs, records }
    if (elapsedMs >= WARNING_MS) console.warn({ ...sample, warningMs: WARNING_MS })
    else console.info(sample)
  }
}
