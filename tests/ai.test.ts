import assert from "node:assert/strict";
import http, { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AIProviderError,
  AIProviderManager,
  OpenAICompatibleProvider,
} from "../src/ai";
import { loadConfig } from "../src/config";
import { SecretStore } from "../src/secret-store";
import { AIInput, AISettings } from "../src/types";

interface CapturedRequest {
  url: string;
  authorization: string | undefined;
  body: Record<string, any>;
}

type Responder = (request: CapturedRequest, response: ServerResponse) => void;

function json(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(payload));
}

async function startMockServer(responder: Responder): Promise<{
  baseUrl: string;
  requests: CapturedRequest[];
  close: () => Promise<void>;
}> {
  const requests: CapturedRequest[] = [];
  const server = http.createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const captured: CapturedRequest = {
        url: request.url ?? "",
        authorization: typeof request.headers.authorization === "string" ? request.headers.authorization : undefined,
        body: raw ? JSON.parse(raw) as Record<string, any> : {},
      };
      requests.push(captured);
      responder(captured, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock_server_address_unavailable");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

function settings(baseUrl: string, supportsImages = false): AISettings {
  return {
    provider: "openai-compatible",
    baseUrl,
    model: "modelo-de-teste",
    keyPresent: true,
    supportsImages,
    lastTestStatus: "not_tested",
    lastImageTestStatus: "not_tested",
  };
}

function input(baseUrl: string): AIInput {
  return {
    systemPrompt: "Responda de forma cordial.",
    company: loadConfig({ dataDir: baseUrl }).company,
    contact: {
      contactId: "cliente-teste",
      paused: false,
      handoffActive: false,
      memory: { products: [], preferences: [], commitments: [], notes: [] },
    },
    history: [],
    currentText: "Olá",
  };
}

async function run(): Promise<void> {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "secretaria-ai-contract-"));
  try {
    const server = await startMockServer((request, response) => {
      assert.equal(request.url, "/v1/chat/completions");
      json(response, 200, { choices: [{ message: { content: "Conexão confirmada." } }] });
    });
    try {
      const provider = new OpenAICompatibleProvider({
        baseUrl: `${server.baseUrl}/v1/`,
        model: "modelo-de-teste",
        apiKey: "chave-ficticia",
        timeoutMs: 1000,
      });
      const result = await provider.complete(input(tempDir));
      assert.equal(result.reply, "Conexão confirmada.");
      assert.equal(server.requests[0].authorization, "Bearer chave-ficticia");
      assert.equal(server.requests[0].body.model, "modelo-de-teste");
      assert.equal(server.requests[0].body.response_format, undefined);
    } finally {
      await server.close();
    }

    const normalizedEndpoint = await startMockServer((_request, response) => {
      json(response, 200, { choices: [{ message: { content: JSON.stringify({
        reply: "Resposta estruturada.",
        stage: "qualificacao",
        memoryUpdates: { products: ["Plano Crescimento"], conditionsDiscussed: ["condição confirmada"], purchaseIntent: true, purchaseIntentState: "conditional" },
      }) } }] });
    });
    try {
      const provider = new OpenAICompatibleProvider({
        baseUrl: `${normalizedEndpoint.baseUrl}/v1/chat/completions`,
        model: "modelo-de-teste",
        apiKey: "chave-ficticia",
        timeoutMs: 1000,
      });
      const result = await provider.complete(input(tempDir));
      assert.equal(result.reply, "Resposta estruturada.");
      assert.equal(result.stage, "qualificacao");
      assert.deepEqual(result.memoryUpdates?.products, ["Plano Crescimento"]);
      assert.deepEqual(result.memoryUpdates?.conditionsDiscussed, ["condição confirmada"]);
      assert.equal(result.memoryUpdates?.purchaseIntent, true);
      assert.equal(result.memoryUpdates?.purchaseIntentState, "conditional");
      assert.equal(normalizedEndpoint.requests[0].url, "/v1/chat/completions");
    } finally {
      await normalizedEndpoint.close();
    }

    const minimal = await startMockServer((request, response) => {
      json(response, 200, { choices: [{ message: { content: "Disponível." } }] });
    });
    try {
      const manager = new AIProviderManager(settings(`${minimal.baseUrl}/v1`), "chave-ficticia", undefined, false, 1000);
      const result = await manager.test();
      assert.equal(result.ok, true);
      assert.equal(minimal.requests[0].body.messages.length, 1);
      assert.equal(minimal.requests[0].body.messages[0].role, "user");
      assert.equal(minimal.requests[0].body.response_format, undefined);
    } finally {
      await minimal.close();
    }

    const secretServer = await startMockServer((_request, response) => {
      json(response, 200, { choices: [{ message: { content: "Disponível." } }] });
    });
    const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), "secretaria-ai-secret-"));
    try {
      const secretStore = new SecretStore(secretDir);
      secretStore.set("ai-provider-key", "chave-recuperada");
      const manager = new AIProviderManager(settings(`${secretServer.baseUrl}/v1`), undefined, secretStore, false, 1000);
      assert.equal((await manager.test()).ok, true);
      assert.equal(secretServer.requests[0].authorization, "Bearer chave-recuperada");
    } finally {
      await secretServer.close();
      fs.rmSync(secretDir, { recursive: true, force: true });
    }

    const imageServer = await startMockServer((request, response) => {
      const content = request.body.messages?.[0]?.content;
      assert.ok(Array.isArray(content));
      assert.ok(content.some((part: any) => part.type === "image_url"));
      json(response, 200, { choices: [{ message: { content: "Imagem interpretada." } }] });
    });
    try {
      const manager = new AIProviderManager(settings(`${imageServer.baseUrl}/v1`, true), "chave-ficticia", undefined, false, 1000);
      assert.equal((await manager.testImage()).ok, true);
    } finally {
      await imageServer.close();
    }

    const incompatible = await startMockServer((_request, response) => json(response, 200, { output: "sem choices" }));
    try {
      const provider = new OpenAICompatibleProvider({
        baseUrl: `${incompatible.baseUrl}/v1`,
        model: "modelo-de-teste",
        apiKey: "chave-ficticia",
        timeoutMs: 1000,
      });
      await assert.rejects(provider.complete(input(tempDir)), (error: unknown) =>
        error instanceof AIProviderError && error.code === "ai_incompatible_response");
    } finally {
      await incompatible.close();
    }

    const unauthorized = await startMockServer((_request, response) => json(response, 401, { error: "unauthorized" }));
    try {
      const manager = new AIProviderManager(settings(`${unauthorized.baseUrl}/v1`), "chave-ficticia", undefined, false, 1000);
      const result = await manager.test();
      assert.deepEqual(result, { ok: false, error: "ai_api_key_rejected" });
    } finally {
      await unauthorized.close();
    }

    const rateLimited = await startMockServer((_request, response) => json(response, 429, { error: "rate_limited" }));
    try {
      const manager = new AIProviderManager(settings(`${rateLimited.baseUrl}/v1`), "chave-ficticia", undefined, false, 1000);
      const result = await manager.test();
      assert.deepEqual(result, { ok: false, error: "ai_rate_limited" });
    } finally {
      await rateLimited.close();
    }

    const timeoutServer = await startMockServer(() => undefined);
    try {
      const provider = new OpenAICompatibleProvider({
        baseUrl: `${timeoutServer.baseUrl}/v1`,
        model: "modelo-de-teste",
        apiKey: "chave-ficticia",
        timeoutMs: 20,
      });
      await assert.rejects(provider.testConnection(), (error: unknown) =>
        error instanceof AIProviderError && error.code === "ai_timeout");
    } finally {
      await timeoutServer.close();
    }

    console.log("SC-004B AI integration tests: PASS");
    console.log("- contrato choices[0].message.content com texto e conteúdo estruturado interno");
    console.log("- URL /v1 normalizada sem duplicação e Bearer preservado");
    console.log("- teste mínimo, recuperação do SecretStore e interpretação de imagem");
    console.log("- respostas incompatíveis, HTTP 401/429 e timeout classificados");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

run().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
