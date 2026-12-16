---
title: "Zero-Token-Cost Agents: Real-Time JVM & Docker Diagnostics with Java, LangChain4j @Tool, and Local LLMs"
date: "2027-02-07"
excerpt: "Transform your passive local Java RAG service into an autonomous diagnostic agent using LangChain4j's @Tool annotation, Java ManagementFactory metrics, and real-time container health checks."
category: "engineering"
author: "Tiago"
draft: false
---

Across the previous five posts, we built a complete, isolated, zero-token-cost AI stack with Java, Virtual Threads, LangChain4j, local ONNX embeddings, PostgreSQL (`pgvector` + JSONB chat memory), Server-Sent Events (SSE), and asynchronous SHA-256 document ingestion.

However, even with RAG and conversational memory, our assistant is still **passive**: it can read static runbooks from `./docs`, yet it has zero visibility into what is actually happening on the machine right now. If an engineer asks *"Is our memory usage critical right now, and which runbook procedure applies?"*, a traditional RAG pipeline can only quote documentation—it cannot inspect live JVM heap metrics or check if local services are healthy.

In this final post of the series, we will upgrade `JvmDiagnosticsApp` from a passive Q&A service into an **autonomous local diagnostic agent** using LangChain4j's `@Tool` annotation and **Qwen 2.5 3B Instruct**.

## Running a Tool-Capable Model in Docker

For agentic workflows where the LLM must emit structured OpenAI-compatible `tool_calls` JSON payloads reliably on CPU, we run **Qwen 2.5 3B Instruct** (`q4_k_m` quantization, ~2.1 GB RAM) inside our existing `llama.cpp` Docker container.

Download the GGUF weights into `./models`:

```bash
wget -O ./models/Qwen2.5-3B-Instruct-Q4_K_M.gguf \
  https://huggingface.co/Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/qwen2.5-3b-instruct-q4_k_m.gguf
```

Update the model path in `docker-compose.yml` and restart `llama-api`:

```yaml
services:
  llama-api:
    image: llama-pi
    container_name: llama-api
    ports:
      - "8000:8000"
    volumes:
      - ./models:/models
    restart: unless-stopped
    command: >
      -m /models/Qwen2.5-3B-Instruct-Q4_K_M.gguf
      --host 0.0.0.0
      --port 8000
      -t 4
```

Thanks to LangChain4j's unified `OpenAiChatModel` abstraction, swapping the underlying GGUF model requires only updating `.modelName("Qwen2.5-3B-Instruct")` in Java.

## Architecture: Combining Local Tools with RAG

When you register a `@Tool`-annotated Java class with `AiServices`, LangChain4j automatically converts your method signatures and `@Tool` descriptions into JSON Schema tool definitions and sends them to `llama.cpp`:

1. **Tool Discovery & Selection:** When a user asks a diagnostic question, the local LLM decides whether it needs live system data before answering.
2. **In-Process Execution:** If the LLM emits a `tool_calls` payload, LangChain4j pauses generation, invokes your Java method directly on the current Virtual Thread, and appends the return value to the conversation context.
3. **Grounded Synthesis:** The LLM receives the live tool output—alongside any relevant runbook segments retrieved from `pgvector`—and formulates an actionable diagnosis.

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant JavaApp as Java HTTP Server<br/>(Port 9090 + Virtual Threads)
    participant LC4J as LangChain4j AiServices<br/>(Agent Loop)
    participant Tools as JvmDiagnosticTools<br/>(@Tool Methods)
    participant PG as PostgreSQL + pgvector<br/>(Runbooks :5432)
    participant Docker as llama.cpp Container<br/>(Qwen2.5-3B :8000)

    Client->>+JavaApp: POST /ask ("Check live JVM heap and check if JVM-7731 applies")
    JavaApp->>+LC4J: assistant.chat(prompt)
    LC4J->>+PG: Retrieve matching runbook chunks
    PG-->>-LC4J: Runbook segment for JVM-7731
    LC4J->>+Docker: POST /v1/chat/completions (prompt + context + tool schemas)
    Docker-->>-LC4J: Request tool_call: getJvmMemoryAndThreadStats()
    LC4J->>+Tools: Execute getJvmMemoryAndThreadStats()
    Tools-->>-LC4J: "JVM Live Metrics -> Heap Used: 284 MB / 4096 MB (6.9%)..."
    LC4J->>+Docker: POST /v1/chat/completions (tool result included)
    Docker-->>-LC4J: Final diagnosis combining live metrics + runbook rules
    LC4J-->>-JavaApp: Extracted text answer
    JavaApp-->>-Client: HTTP 200 OK (text/plain)
```
*Figure 1: Agentic execution loop combining live Java @Tool invocations with pgvector runbook retrieval.*

## Building `JvmDiagnosticTools.java`

Using standard JDK APIs (`java.lang.management.ManagementFactory` and `java.net.Socket`), we can expose real-time operational telemetry without adding external monitoring agents or shell-execution risks:

* **`getJvmMemoryAndThreadStats()`:** Reads live heap allocation, active thread count, and JVM uptime directly from `MemoryMXBean` and `ThreadMXBean`.
* **`checkLocalPortHealth(int port)`:** Performs a fast TCP socket probe to verify whether local infrastructure dependencies (`llama-api` on `8000` or `postgres-vector` on `5432`) are reachable.
* **`readRecentAppLogs(int lineCount)`:** Safely reads the last *N* lines of a designated local log file (`./logs/app.log`) with strict bounds checking so the model cannot traverse arbitrary filesystem paths.

Create `JvmDiagnosticTools.java`:

```java
import java.io.IOException;
import java.lang.management.ManagementFactory;
import java.lang.management.MemoryMXBean;
import java.lang.management.ThreadMXBean;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;

import dev.langchain4j.agent.tool.P;
import dev.langchain4j.agent.tool.Tool;

public class JvmDiagnosticTools {

  private static final long MB = 1024 * 1024;

  @Tool("Returns current JVM heap memory usage in MB, live thread count, and uptime.")
  public String getJvmMemoryAndThreadStats() {
    MemoryMXBean memoryBean = ManagementFactory.getMemoryMXBean();
    ThreadMXBean threadBean = ManagementFactory.getThreadMXBean();

    long usedHeapMb = memoryBean.getHeapMemoryUsage().getUsed() / MB;
    long maxHeapMb = memoryBean.getHeapMemoryUsage().getMax() / MB;
    double usagePct = maxHeapMb > 0 ? (usedHeapMb * 100.0) / maxHeapMb : 0.0;
    long uptimeSec = Duration.ofMillis(ManagementFactory.getRuntimeMXBean().getUptime()).toSeconds();

    String result = String.format(
        "JVM Live Metrics -> Heap Used: %d MB / %d MB (%.1f%%) | Live Platform Threads: %d | Uptime: %ds",
        usedHeapMb, maxHeapMb, usagePct, threadBean.getThreadCount(), uptimeSec
    );
    System.out.println("[Tool Executed] " + result);
    return result;
  }

  @Tool("Checks if a local TCP service is reachable on localhost at the given port (e.g., 5432 for PostgreSQL, 8000 for llama.cpp).")
  public String checkLocalPortHealth(
      @P("The TCP port number on localhost to probe, such as 5432 or 8000") int port) {
    if (port < 1 || port > 65535) {
      return "Invalid port number: " + port;
    }

    try (Socket socket = new Socket()) {
      socket.connect(new InetSocketAddress("127.0.0.1", port), 1000);
      String status = "Port " + port + " on localhost is UP and accepting connections.";
      System.out.println("[Tool Executed] " + status);
      return status;
    } catch (IOException e) {
      String status = "Port " + port + " on localhost is DOWN or unreachable (" + e.getMessage() + ").";
      System.out.println("[Tool Executed] " + status);
      return status;
    }
  }

  @Tool("Reads the most recent lines from the local application log file (./logs/app.log) to inspect recent errors.")
  public String readRecentAppLogs(
      @P("Number of recent lines to read, between 1 and 50") int lineCount) {
    int safeLimit = Math.max(1, Math.min(lineCount, 50));
    Path logPath = Path.of("logs", "app.log");

    if (!Files.exists(logPath)) {
      return "No log file found at ./logs/app.log.";
    }

    try {
      List<String> allLines = Files.readAllLines(logPath);
      int fromIndex = Math.max(0, allLines.size() - safeLimit);
      String snippet = String.join("\n", allLines.subList(fromIndex, allLines.size()));
      System.out.println("[Tool Executed] Read last " + (allLines.size() - fromIndex) + " log lines.");
      return snippet.isBlank() ? "Log file is empty." : snippet;
    } catch (IOException e) {
      return "Failed to read log file: " + e.getMessage();
    }
  }
}
```

## Wiring `@Tool` + RAG in `JvmDiagnosticsApp.java`

Notice that zero new Maven dependencies are required—`@Tool` and `.tools(...)` are already part of `dev.langchain4j:langchain4j`. Update `JvmDiagnosticsApp.java` to point to `Qwen2.5-3B-Instruct` and register `new JvmDiagnosticTools()` on `AiServices`:

```java
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.Executors;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import dev.langchain4j.data.segment.TextSegment;
import dev.langchain4j.model.chat.ChatModel;
import dev.langchain4j.model.embedding.EmbeddingModel;
import dev.langchain4j.model.embedding.onnx.allminilml6v2.AllMiniLmL6V2EmbeddingModel;
import dev.langchain4j.model.openai.OpenAiChatModel;
import dev.langchain4j.rag.content.retriever.ContentRetriever;
import dev.langchain4j.rag.content.retriever.EmbeddingStoreContentRetriever;
import dev.langchain4j.service.AiServices;
import dev.langchain4j.service.SystemMessage;
import dev.langchain4j.store.embedding.EmbeddingStore;
import dev.langchain4j.store.embedding.pgvector.PgVectorEmbeddingStore;

public class JvmDiagnosticsApp {

  interface Assistant {
    @SystemMessage("""
        You are an autonomous JVM and infrastructure diagnostics agent.
        Use your available tools whenever the user asks about live memory, threads, logs, or service port status.
        Cross-reference live tool findings with the retrieved runbook context when applicable, and be concise.
        """)
    String chat(String userMessage);
  }

  private final Assistant assistant;

  public JvmDiagnosticsApp() {
    // 1. Tool-capable local LLM runtime (Qwen 2.5 3B GGUF via llama.cpp)
    ChatModel model = OpenAiChatModel.builder()
        .baseUrl("http://localhost:8000/v1")
        .apiKey("not-needed")
        .modelName("Qwen2.5-3B-Instruct")
        .maxTokens(400)
        .timeout(Duration.ofSeconds(60))
        .build();

    // 2. Local ONNX Embedding Model & pgvector store (populated via POST /ingest)
    EmbeddingModel embeddingModel = new AllMiniLmL6V2EmbeddingModel();

    EmbeddingStore<TextSegment> embeddingStore = PgVectorEmbeddingStore.builder()
        .host("localhost")
        .port(5432)
        .database("rag_db")
        .user("ai_user")
        .password("ai_password")
        .table("jvm_docs_embeddings")
        .dimension(embeddingModel.dimension())
        .createTable(true)
        .build();

    ContentRetriever contentRetriever = EmbeddingStoreContentRetriever.builder()
        .embeddingStore(embeddingStore)
        .embeddingModel(embeddingModel)
        .maxResults(3)
        .minScore(0.4)
        .build();

    // 3. Bind LLM + RAG ContentRetriever + Live @Tool methods
    this.assistant = AiServices.builder(Assistant.class)
        .chatModel(model)
        .contentRetriever(contentRetriever)
        .tools(new JvmDiagnosticTools())
        .maxSequentialToolsInvocations(5)
        .build();
  }

  public static void main(String[] args) throws IOException {
    var app = new JvmDiagnosticsApp();

    var server = HttpServer.create(new InetSocketAddress("0.0.0.0", 9090), 0);
    server.setExecutor(Executors.newVirtualThreadPerTaskExecutor());

    server.createContext("/ask", app::ask);

    server.start();
    System.out.println("Diagnostic Agent running at http://localhost:9090");
  }

  private void ask(HttpExchange exchange) throws IOException {
    try {
      if (!exchange.getRequestMethod().equals("POST")) {
        respond(exchange, 405, "Method not allowed. Use POST.");
        return;
      }

      String prompt = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
      if (prompt.isBlank()) {
        respond(exchange, 400, "Prompt cannot be empty.");
        return;
      }

      System.out.println("Received prompt: " + prompt);

      String aiResponse = assistant.chat(prompt);
      respond(exchange, 200, aiResponse);

    } catch (Exception e) {
      e.printStackTrace();
      respond(exchange, 500, "Internal error: " + e.getMessage());
    }
  }

  private void respond(HttpExchange exchange, int status, String message) throws IOException {
    byte[] bytes = message.getBytes(StandardCharsets.UTF_8);
    exchange.getResponseHeaders().set("Content-Type", "text/plain; charset=UTF-8");
    exchange.sendResponseHeaders(status, bytes.length);

    try (var output = exchange.getResponseBody()) {
      output.write(bytes);
    }
  }
}
```

## Testing the Diagnostic Agent End-to-End

Start the application:

```bash
mvn clean compile exec:java
```

Now ask a question that requires **both** live telemetry and static runbook knowledge (`notes.txt` from our RAG setup):

```bash
curl -X POST http://localhost:9090/ask \
  -H "Content-Type: text/plain" \
  -d "Check our live JVM heap usage and verify if PostgreSQL on port 5432 is healthy. Based on our runbook, are we at risk of JVM-7731?"
```

In your Java console, you will see LangChain4j automatically invoke both tools before generating the final response:

```text
Received prompt: Check our live JVM heap usage and verify if PostgreSQL on port 5432 is healthy. Based on our runbook, are we at risk of JVM-7731?
[Tool Executed] JVM Live Metrics -> Heap Used: 284 MB / 4096 MB (6.9%) | Live Platform Threads: 18 | Uptime: 42s
[Tool Executed] Port 5432 on localhost is UP and accepting connections.
```

And the HTTP client receives a synthesized diagnosis combining live system state with your private runbook rules:

```text
1. **Live JVM Heap:** Currently using **284 MB out of 4096 MB (6.9%)** with 18 live threads.
2. **PostgreSQL Health:** Port **5432** is UP and accepting connections.
3. **Risk of JVM-7731 (G1GC Humongous Allocation Spike):** Low overall heap pressure right now, though per our runbook, JVM-7731 is triggered by single object allocations exceeding 50% of a G1 region size rather than total heap percentage. If frequent Full GC pauses occur, set `-XX:G1HeapRegionSize=16m`.
```

## Security Guardrails for Local `@Tool` Methods

Because an LLM can be tricked via prompt injection inside untrusted documents or user prompts, treat every `@Tool` method like a public API boundary:

* **Never expose arbitrary shell execution:** Avoid wrapping `ProcessBuilder("bash", "-c", userCmd)` in a `@Tool`. Expose narrow, read-only methods with explicit parameters (like `checkLocalPortHealth(int port)`).
* **Constrain inputs and outputs:** Cap log tail counts (`Math.min(lineCount, 50)`) and restrict file reads to hardcoded paths so a tool call cannot dump huge files that overflow your local model's context window.
* **Guard against infinite tool loops:** Setting `.maxSequentialToolsInvocations(5)` on `AiServices.builder(...)` ensures the agent terminates cleanly instead of looping on CPU.

## Series Recap: The Complete Zero-Token-Cost Java AI Stack

Over these six articles, we built a self-contained, production-minded AI architecture using standard Java and PostgreSQL without spending a single cent on cloud LLM APIs:

1. **Local Inference:** Running quantized GGUF models on CPU with `llama.cpp`, Docker, and Java Virtual Threads.
2. **Private RAG:** In-JVM ONNX embeddings (`AllMiniLmL6V2`) paired with `pgvector`.
3. **Real-Time UX:** Sub-second perceived latency via Server-Sent Events (SSE) and `StreamingChatModel`.
4. **Persistent Memory:** Multi-session chat history stored as `JSONB` in PostgreSQL via `ChatMemoryStore`.
5. **Idempotent Ingestion:** Non-blocking `POST /ingest` with SHA-256 content deduplication.
6. **Autonomous Agents:** Real-time JVM and infrastructure diagnostics via LangChain4j `@Tool` methods.
