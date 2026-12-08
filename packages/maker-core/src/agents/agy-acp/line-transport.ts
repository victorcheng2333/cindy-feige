export interface AcpTransportClosed {
  reason: 'peer-exited' | 'closed-by-client' | 'protocol-error';
  detail?: string;
  userMessage?: string;
  errorReason?: string;
}

export interface AcpLineTransport {
  write(line: string): void;
  onLine(listener: (line: string) => void): () => void;
  onClose(listener: (info: AcpTransportClosed) => void): () => void;
  close(): Promise<void>;
}

export const ACP_DEFAULT_MAX_LINE_CHARS = 32 * 1024 * 1024;

export class AcpLineTooLongError extends Error {
  constructor(readonly limit: number) {
    super(`ACP message exceeded ${limit} characters`);
    this.name = 'AcpLineTooLongError';
  }
}

export class AcpLineDecoder {
  private readonly parts: string[] = [];
  private bufferedChars = 0;
  private readonly decoder = new TextDecoder('utf-8');

  constructor(
    private readonly onLine: (line: string) => void,
    private readonly maxLineChars = ACP_DEFAULT_MAX_LINE_CHARS,
  ) {}

  push(chunk: string | Uint8Array): void {
    const text = typeof chunk === 'string' ? chunk : this.decoder.decode(chunk, { stream: true });
    let start = 0;
    for (let newline = text.indexOf('\n'); newline !== -1; newline = text.indexOf('\n', start)) {
      this.append(text.slice(start, newline));
      this.emit();
      start = newline + 1;
    }
    this.append(text.slice(start));
  }

  flush(): void {
    this.push(this.decoder.decode());
    this.emit();
  }

  private append(part: string): void {
    if (!part.length) return;
    this.bufferedChars += part.length;
    if (this.bufferedChars > this.maxLineChars) {
      this.parts.length = 0;
      this.bufferedChars = 0;
      throw new AcpLineTooLongError(this.maxLineChars);
    }
    this.parts.push(part);
  }

  private emit(): void {
    const raw = this.parts.join('');
    this.parts.length = 0;
    this.bufferedChars = 0;
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.trim().length > 0) this.onLine(line);
  }
}
