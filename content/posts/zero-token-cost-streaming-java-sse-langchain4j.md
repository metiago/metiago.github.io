---
title: "Zero-Token-Cost Streaming: Cutting Perceived AI Latency with Java 21 Virtual Threads, SSE, and LangChain4j"
date: "2026-12-15"
excerpt: "Learn how to eliminate CPU inference wait times in your local Java RAG service by streaming tokens in real time using Server-Sent Events (SSE), Java 21 Virtual Threads, and LangChain4j's StreamingChatModel."
category: "engineering"
author: "Tiago"
draft: false
---

In the previous two posts, we built a 100% private, zero-token-cost AI stack combining Java 21, Virtual Threads, LangChain4j, in-JVM ONNX embeddings, PostgreSQL with `pgvector`, and a local `Phi-3-mini` GGUF model running on CPU inside Docker via `llama.cpp`.

While keeping inference on your own CPU preserves data privacy and eliminates per-token cloud bills, it introduces a noticeable user experience bottleneck: **synchronous latency**. Generating 300 to 500 tokens on a standard CPU can take anywhere from 5 to 15 seconds. Behind a traditional blocking `POST /ask` endpoint, the client stares at an empty spinner in complete silence until the final token finishes generating.

We do not need expensive GPUs to fix how fast our service *feels*. By switching to **Server-Sent Events (SSE)**, we can stream tokens to the client the exact millisecond `llama.cpp` produces them—dramatically lowering **Time-to-First-Token (TTFT)** while keeping our Java backend lightweight with Virtual Threads.

## Architecture: Non-Blocking SSE with Virtual Threads

Upgrading from synchronous responses to real-time token streaming requires zero changes to our Docker containers (`llama-api` and `postgres-vector`) or our `pom.xml` dependencies. Everything happens inside our Java application layer:

* **`OpenAiStreamingChatModel` & `TokenStream`:** Instead of blocking until the entire completion arrives from `llama.cpp`, LangChain4j opens a streaming HTTP connection to `http://localhost:8000/v1` and emits each token via reactive callbacks (`onPartialResponse`, `onCompleteResponse`, `onError`).
* **HTTP Chunked Transfer Encoding + SSE (`text/event-stream`):** Java's built-in `com.sun.net.httpserver.HttpServer` natively supports streaming responses when we pass `0` as the response length in `sendResponseHeaders(200, 0)`. Each token is flushed immediately over the socket using the standard `data: <token>\n\n` SSE wire format.
* **Cheap Parking with Virtual Threads:** Because `TokenStream.start()` executes asynchronously on LangChain4j's HTTP client threads, we use a `CompletableFuture<Void>` to keep the `HttpExchange` open until streaming finishes. Since every incoming request runs on a **Java 21 Virtual Thread**, calling `streamDone.join()` parks the virtual thread with virtually zero memory overhead without pinning or blocking underlying OS carrier threads.

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant JavaApp as Java HTTP Server<br/>(Port 9090 + Virtual Threads)
    participant ONNX as Local Embedding Model<br/>(AllMiniLmL6V2 / ONNX)
    participant PG as PostgreSQL + pgvector<br/>(Port 5432)
    participant LC4J as LangChain4j AiServices<br/>(StreamingChatModel)
    participant Docker as llama.cpp Container<br/>(Phi-3-mini :8000)

    Client->>+JavaApp: POST /ask ("What does error code JVM-9942 mean?")
    JavaApp-->>Client: HTTP 200 OK (Content-Type: text/event-stream)
    JavaApp->>+ONNX: Embed user question
    ONNX-->>-JavaApp: Query vector (384-dim)
    JavaApp->>+PG: Similarity search (Top 3 matches)
    PG-->>-JavaApp: Relevant runbook segments
    JavaApp->>+LC4J: Augment prompt & start TokenStream
    LC4J->>+Docker: POST /v1/chat/completions (stream: true)

    loop Token-by-Token CPU Generation
        Docker-->>LC4J: SSE chunk (token)
        LC4J-->>JavaApp: onPartialResponse(token)
        JavaApp-->>Client: Flush "data: <token>\n\n"
    end

    Docker-->>-LC4J: Stream finished
    LC4J-->>-JavaApp: onCompleteResponse()
    JavaApp-->>-Client: Flush "data: [DONE]\n\n" & close stream
```
*Figure 1: End-to-end streaming RAG pipeline using Java 21 Virtual Threads, SSE, pgvector, and llama.cpp.*

## Updating JvmDiagnosticsApp.java for SSE

Update `JvmDiagnosticsApp.java` to replace `OpenAiChatModel` with `OpenAiStreamingChatModel`, update the `Assistant` interface to return `TokenStream`, and stream SSE events directly to `HttpExchange`:

```java
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executors;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import dev.langchain4j.data.document.loader.FileSystemDocumentLoader;
import dev.langchain4j.data.document.splitter.DocumentSplitters;
import dev.langchain4j.data.segment.TextSegment;
import dev.langchain4j.model.chat.StreamingChatModel;
import dev.langchain4j.model.embedding.EmbeddingModel;
import dev.langchain4j.model.embedding.onnx.allminilml6v2.AllMiniLmL6V2EmbeddingModel;
import dev.langchain4j.model.openai.OpenAiStreamingChatModel;
import dev.langchain4j.rag.content.retriever.ContentRetriever;
import dev.langchain4j.rag.content.retriever.EmbeddingStoreContentRetriever;
import dev.langchain4j.service.AiServices;
import dev.langchain4j.service.SystemMessage;
import dev.langchain4j.service.TokenStream;
import dev.langchain4j.store.embedding.EmbeddingStore;
import dev.langchain4j.store.embedding.EmbeddingStoreIngestor;
import dev.langchain4j.store.embedding.pgvector.PgVectorEmbeddingStore;

public class JvmDiagnosticsApp {

  interface Assistant {
    @SystemMessage("""
        You are a helpful and concise technical assistant.
        Answer using ONLY the provided context.
        Focus strictly on the specific error code or topic asked by the user and ignore unrelated entries in the context.
        """)
    TokenStream chat(String userMessage);
  }

  private final Assistant assistant;

  public JvmDiagnosticsApp() {
    // 1. Local LLM runtime with token streaming enabled (llama.cpp container)
    StreamingChatModel streamingModel = OpenAiStreamingChatModel.builder()
        .baseUrl("http://localhost:8000/v1")
        .apiKey("not-needed")
        .modelName("Phi-3-mini-4k-instruct")
        .maxTokens(512)
        .timeout(Duration.ofSeconds(60))
        .build();

    // 2. Local ONNX Embedding Model (runs on CPU inside the JVM)
    EmbeddingModel embeddingModel = new AllMiniLmL6V2EmbeddingModel();

    // 3. PostgreSQL + pgvector store
    EmbeddingStore<TextSegment> embeddingStore = PgVectorEmbeddingStore.builder()
        .host("localhost")
        .port(5432)
        .database("rag_db")
        .user("ai_user")
        .password("ai_password")
        .table("jvm_docs_embeddings")
        .dimension(embeddingModel.dimension()) // 384 dimensions
        .createTable(true)
        .build();

    // 4. Ingest local documents into pgvector
    ingestDocuments(embeddingStore, embeddingModel);

    // 5. Retrieve top 3 matching segments for each query
    ContentRetriever contentRetriever = EmbeddingStoreContentRetriever.builder()
        .embeddingStore(embeddingStore)
        .embeddingModel(embeddingModel)
        .maxResults(3)
        .minScore(0.4)
        .build();

    // 6. Bind StreamingChatModel + ContentRetriever to our declarative interface
    this.assistant = AiServices.builder(Assistant.class)
        .streamingChatModel(streamingModel)
        .contentRetriever(contentRetriever)
        .build();
  }

  private void ingestDocuments(EmbeddingStore<TextSegment> store, EmbeddingModel embeddingModel) {
    String docsDir = System.getenv().getOrDefault("DOCS_PATH", "docs");
    Path docsPath = Path.of(docsDir).toAbsolutePath();

    if (!Files.isDirectory(docsPath)) {
      System.out.println("Docs folder not found at: " + docsPath);
      return;
    }

    var documents = FileSystemDocumentLoader.loadDocuments(docsPath);
    if (documents.isEmpty()) return;

    EmbeddingStoreIngestor ingestor = EmbeddingStoreIngestor.builder()
        .documentSplitter(DocumentSplitters.recursive(500, 50))
        .embeddingModel(embeddingModel)
        .embeddingStore(store)
        .build();

    ingestor.ingest(documents);
    System.out.println("Ingestion complete: " + documents.size() + " document(s) indexed into pgvector.");
  }

  public static void main(String[] args) throws IOException {
    var app = new JvmDiagnosticsApp();

    var server = HttpServer.create(new InetSocketAddress("0.0.0.0", 9090), 0);
    server.setExecutor(Executors.newVirtualThreadPerTaskExecutor());

    server.createContext("/ask", app::ask);

    server.start();
    System.out.println("Server running at http://localhost:9090");
  }

  private void ask(HttpExchange exchange) throws IOException {
    try {
      if (!exchange.getRequestMethod().equals("POST")) {
        respondError(exchange, 405, "Method not allowed. Use POST.");
        return;
      }

      String prompt = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
      if (prompt.isBlank()) {
        respondError(exchange, 400, "Prompt cannot be empty.");
        return;
      }

      System.out.println("Received prompt: " + prompt);

      // Configure Server-Sent Events (SSE) headers
      exchange.getResponseHeaders().set("Content-Type", "text/event-stream; charset=UTF-8");
      exchange.getResponseHeaders().set("Cache-Control", "no-cache");
      exchange.getResponseHeaders().set("Connection", "keep-alive");

      // Passing 0 enables HTTP chunked transfer encoding in Java's HttpServer
      exchange.sendResponseHeaders(200, 0);

      CompletableFuture<Void> streamDone = new CompletableFuture<>();
      OutputStream output = exchange.getResponseBody();

      assistant.chat(prompt)
          .onPartialResponse(token -> {
            try {
              // Escape raw newlines inside a token so each SSE frame remains valid
              String sseEvent = "data: " + token.replace("\n", "\\n") + "\n\n";
              output.write(sseEvent.getBytes(StandardCharsets.UTF_8));
              output.flush();
            } catch (IOException e) {
              // Client disconnected mid-stream
              streamDone.completeExceptionally(e);
            }
          })
          .onCompleteResponse(response -> {
            try {
              output.write("data: [DONE]\n\n".getBytes(StandardCharsets.UTF_8));
              output.flush();
              streamDone.complete(null);
            } catch (IOException e) {
              streamDone.completeExceptionally(e);
            }
          })
          .onError(error -> {
            error.printStackTrace();
            streamDone.completeExceptionally(error);
          })
          .start();

      // Park the Virtual Thread cheaply until token streaming finishes
      streamDone.join();
      output.close();

    } catch (Exception e) {
      e.printStackTrace();
      if (exchange.getResponseCode() == -1) {
        respondError(exchange, 500, "Internal error: " + e.getMessage());
      } else {
        exchange.close();
      }
    }
  }

  private void respondError(HttpExchange exchange, int status, String message) throws IOException {
    byte[] bytes = message.getBytes(StandardCharsets.UTF_8);
    exchange.getResponseHeaders().set("Content-Type", "text/plain; charset=UTF-8");
    exchange.sendResponseHeaders(status, bytes.length);

    try (var output = exchange.getResponseBody()) {
      output.write(bytes);
    }
  }
}
```

## Testing SSE in Real Time with `curl`

Make sure no previous instance of `JvmDiagnosticsApp` is still bound to port `9090`, then compile and start the updated service:

```bash
mvn clean compile exec:java
```

To observe SSE frames arriving in real time without CLI output buffering, pass `-N` (`--no-buffer`) and `-i` (include HTTP headers) to `curl`:

```bash
curl -N -i -X POST http://localhost:9090/ask \
  -H "Content-Type: text/plain" \
  -d "What does error code JVM-9942 mean and how do I fix it?"
```

The `HTTP/1.1 200 OK` and `Content-type: text/event-stream` headers arrive immediately, followed by individual token events streamed live from your CPU:

```text
HTTP/1.1 200 OK
Date: Tue, 15 Dec 2026 14:10:00 GMT
Content-type: text/event-stream; charset=UTF-8
Cache-control: no-cache
Connection: keep-alive
Transfer-encoding: chunked

data:  Error

data:  code

data:  JVM

data: -

data: 9

data: 9

data: 4

data: 2

data:  indicates

data:  Connection

data:  Pool

data:  Exhaustion

...

data: [DONE]
```

### Consuming the Stream from a Browser Client

Because our endpoint follows the standard `data: <payload>\n\n` SSE framing over `POST`, any web frontend can render a live typewriter effect using the native `fetch()` and `ReadableStream` APIs—without third-party client libraries:

```javascript
const response = await fetch("http://localhost:9090/ask", {
  method: "POST",
  headers: { "Content-Type": "text/plain" },
  body: "What does error code JVM-9942 mean and how do I fix it?"
});

const reader = response.body.getReader();
const decoder = new TextDecoder();

while (true) {
  const { done, value } = await reader.read();
  if (done) break;

  const chunk = decoder.decode(value, { stream: true });
  for (const line of chunk.split("\n\n")) {
    if (line.startsWith("data: ") && line !== "data: [DONE]") {
      const token = line.slice(6).replaceAll("\\n", "\n");
      process.stdout.write(token); // Or append to a DOM element
    }
  }
}
```

## Production Considerations for Streaming Endpoints

When deploying SSE endpoints behind reverse proxies or load balancers, keep three operational details in mind:

* **Disable proxy buffering:** Reverse proxies such as Nginx buffer upstream responses by default, which breaks real-time streaming. Add `X-Accel-Buffering: no` to your response headers or configure `proxy_buffering off;` in Nginx.
* **Escape newlines inside tokens:** In the SSE specification, `\n\n` delimits the end of an event frame. Escaping newline characters (`token.replace("\n", "\\n")`) before writing to the socket prevents multi-line code blocks or paragraphs from splitting prematurely across frames.
* **Handle client disconnects gracefully:** If a user closes their browser tab mid-generation, `output.write(...)` throws an `IOException` (`Broken pipe`). Catching it inside `onPartialResponse` and completing `streamDone` exceptionally ensures the Virtual Thread cleans up immediately instead of hanging until `timeout`.

## Final Thoughts

By combining Java 21 Virtual Threads, `HttpServer` chunked encoding, and LangChain4j's `StreamingChatModel`, we turned a sluggish synchronous CPU inference call into an instant, responsive streaming experience—still with zero external API calls, zero GPU hardware, and zero token costs.
