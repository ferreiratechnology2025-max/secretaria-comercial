import { ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { SpeechToTextInput, SpeechToTextPort, SpeechTranscript } from "./voice";

export interface FasterWhisperOptions {
  model: string;
  modelRoot: string;
  workerPath: string;
  timeoutMs: number;
  pythonExecutable?: string;
}

interface WorkerResponse {
  id: number;
  ok: boolean;
  text?: string;
  language?: string;
  confidence?: number;
  durationMs?: number;
  error?: string;
}

interface PendingRequest {
  resolve: (value: SpeechTranscript) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/** TypeScript port backed by a persistent, lazy Python Faster Whisper worker. */
export class FasterWhisperSpeechToText implements SpeechToTextPort {
  private worker: ChildProcessWithoutNullStreams | undefined;
  private outputBuffer = "";
  private sequence = 0;
  private readonly pending = new Map<number, PendingRequest>();

  public constructor(private readonly options: FasterWhisperOptions) {}

  public async transcribe(input: SpeechToTextInput): Promise<SpeechTranscript> {
    if (!input.audio.byteLength) throw new Error("stt_audio_empty");
    const worker = this.ensureWorker();
    const id = ++this.sequence;
    const payload = JSON.stringify({
      id,
      audioBase64: Buffer.from(input.audio).toString("base64"),
      mimeType: input.mimeType,
      language: input.language || "pt",
      prompt: input.prompt,
    });

    return new Promise<SpeechTranscript>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.rejectRequest(id, new Error("stt_timeout"));
        this.terminate(new Error("stt_worker_reset"));
      }, Math.max(1_000, this.options.timeoutMs));
      this.pending.set(id, { resolve, reject, timer });
      try {
        worker.stdin.write(`${payload}\n`);
      } catch {
        this.rejectRequest(id, new Error("stt_worker_unavailable"));
      }
    });
  }

  public close(): void {
    this.terminate(new Error("stt_worker_closed"));
  }

  private ensureWorker(): ChildProcessWithoutNullStreams {
    if (this.worker && this.worker.exitCode === null && !this.worker.killed) return this.worker;
    const child = spawn(
      this.options.pythonExecutable ?? process.env.SECRETARIA_PYTHON_EXECUTABLE ?? "python",
      [
        this.options.workerPath,
        "--model",
        this.options.model || "base",
        "--model-root",
        this.options.modelRoot,
        "--device",
        "cpu",
        "--compute-type",
        "int8",
      ],
      { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    ) as ChildProcessWithoutNullStreams;
    this.worker = child;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.consumeOutput(chunk));
    // Keep diagnostics out of the application log and do not expose local paths
    // or model details through the commercial response path.
    child.stderr.on("data", () => undefined);
    child.on("error", () => {
      if (this.worker === child) this.worker = undefined;
      this.rejectAll(new Error("stt_worker_unavailable"));
    });
    child.on("exit", () => {
      if (this.worker === child) this.worker = undefined;
      this.rejectAll(new Error("stt_worker_unavailable"));
    });
    return child;
  }

  private consumeOutput(chunk: string): void {
    this.outputBuffer += chunk;
    while (true) {
      const newline = this.outputBuffer.indexOf("\n");
      if (newline < 0) return;
      const line = this.outputBuffer.slice(0, newline).trim();
      this.outputBuffer = this.outputBuffer.slice(newline + 1);
      if (!line) continue;
      let response: WorkerResponse;
      try {
        response = JSON.parse(line) as WorkerResponse;
      } catch {
        continue;
      }
      const request = this.pending.get(response.id);
      if (!request) continue;
      clearTimeout(request.timer);
      this.pending.delete(response.id);
      if (!response.ok) {
        request.reject(new Error(response.error || "stt_transcription_failed"));
        continue;
      }
      request.resolve({
        text: (response.text ?? "").trim(),
        language: response.language,
        confidence: response.confidence,
        durationMs: response.durationMs,
      });
    }
  }

  private rejectRequest(id: number, error: Error): void {
    const request = this.pending.get(id);
    if (!request) return;
    clearTimeout(request.timer);
    this.pending.delete(id);
    request.reject(error);
  }

  private rejectAll(error: Error): void {
    for (const [id, request] of this.pending) {
      clearTimeout(request.timer);
      this.pending.delete(id);
      request.reject(error);
    }
  }

  private terminate(error: Error): void {
    const worker = this.worker;
    this.worker = undefined;
    this.outputBuffer = "";
    if (worker && !worker.killed && worker.exitCode === null) worker.kill();
    this.rejectAll(error);
  }
}
