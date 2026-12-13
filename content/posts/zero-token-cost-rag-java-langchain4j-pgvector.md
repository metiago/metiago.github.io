---
title: "Zero-Token-Cost RAG: Building a Private Knowledge Base with Java, LangChain4j, and pgvector"
date: "2026-11-04"
excerpt: "Learn how to add private, in-house Retrieval-Augmented Generation (RAG) to your local Java AI service using ONNX embeddings, PostgreSQL with pgvector, and Docker—with zero external API calls."
category: "engineering"
author: "Tiago"
draft: false
---

In the previous post, we built a zero-token-cost web service connecting Java 21, Virtual Threads, and LangChain4j to a local `Phi-3-mini` GGUF model running inside Docker via `llama.cpp`.

While that setup gives you complete privacy and predictable CPU compute costs, small open-source models have a major limitation: **they only know what they were trained on**. If you ask your local assistant about internal error codes, proprietary runbooks, or company policies, it will either guess or politely admit it lacks context.

Sending private engineering docs to a hosted vector database or a cloud embedding API defeats the purpose of keeping your LLM on-premise. To preserve strict data compliance (such as LGPD or GDPR) and keep token costs at zero, the entire **Retrieval-Augmented Generation (RAG)** pipeline—chunking, embedding generation, and vector search—must also run inside your own infrastructure.

In this guide, we will upgrade our Java application to ingest local documentation, generate 384-dimensional embeddings directly inside the JVM via ONNX, store them in PostgreSQL with `pgvector`, and retrieve relevant context automatically on every `/ask` request.

## Architecture

To keep the stack lightweight and self-contained, we add two components to our existing setup without introducing any external cloud dependencies:

* **In-process ONNX Embeddings (`AllMiniLmL6V2EmbeddingModel`):** Instead of spinning up a separate Python microservice just to vectorize text, LangChain4j runs the `all-MiniLM-L6-v2` model natively inside your Java process using ONNX Runtime on the CPU.
* **PostgreSQL + `pgvector`:** A single Docker container stores both the raw text chunks and their corresponding 384-dimensional vectors, performing cosine similarity searches right alongside your relational infrastructure.

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant JavaApp as Java HTTP Server<br/>(Port 9090 + Virtual Threads)
    participant ONNX as Local Embedding Model<br/>(AllMiniLmL6V2 / ONNX)
    participant PG as PostgreSQL + pgvector<br/>(Port 5432)
    participant LC4J as LangChain4j AiServices
    participant Docker as llama.cpp Container<br/>(Phi-3-mini :8000)

    Note over JavaApp,PG: Startup Phase: Document Ingestion
    JavaApp->>ONNX: Vectorize chunks from ./docs/notes.txt
    ONNX-->>JavaApp: 384-dim float[] embeddings
    JavaApp->>PG: Store text + metadata + vectors

    Note over Client,Docker: Runtime Phase: Semantic Retrieval + Generation
    Client->>+JavaApp: POST /ask ("What does error code JVM-9942 mean?")
    JavaApp->>+ONNX: Embed user question
    ONNX-->>-JavaApp: Query vector
    JavaApp->>+PG: Similarity search (Top 3 matches)
    PG-->>-JavaApp: Relevant runbook segments
    JavaApp->>+LC4J: Augment prompt with retrieved context
    LC4J->>+Docker: POST /v1/chat/completions
    Docker-->>-LC4J: Grounded response
    LC4J-->>-JavaApp: Extracted answer
    JavaApp-->>-Client: HTTP 200 OK (text/plain)
```
*Figure 1: End-to-end local RAG flow combining in-JVM ONNX embeddings, pgvector storage, and llama.cpp inference.*

## Building Components

### 1. Adding `pgvector` and Adminer to `docker-compose.yml`

Rather than manually compiling vector extensions inside a standard Postgres image, we can use the official `pgvector/pgvector:pg16` image. We will also add **Adminer**, a lightweight (~30 MB) database UI, so we can visually inspect how our text chunks and float arrays are stored.

Update your `docker-compose.yml`:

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
      -m /models/Phi-3-mini-4k-instruct-q4.gguf
      --host 0.0.0.0
      --port 8000
      -t 4

  postgres-vector:
    image: pgvector/pgvector:pg16
    container_name: postgres-vector
    ports:
      - "5432:5432"
    environment:
      POSTGRES_USER: ai_user
      POSTGRES_PASSWORD: ai_password
      POSTGRES_DB: rag_db
    volumes:
      - pgdata:/var/lib/postgresql/data
    restart: unless-stopped
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ai_user -d rag_db"]
      interval: 5s
      timeout: 5s
      retries: 5

  adminer:
    image: adminer
    container_name: postgres-ui
    ports:
      - "8080:8080"
    restart: unless-stopped
    depends_on:
      - postgres-vector

volumes:
  pgdata:
```

Start the new database and UI containers:

```bash
docker compose up -d postgres-vector adminer
```

### 2. Adding LangChain4j RAG Dependencies (`pom.xml`)

Next, add the `pgvector` store integration and the local `all-minilm-l6-v2` ONNX embedding model to your `<dependencies>` section in `pom.xml`:

```xml
        <!-- Vector store integration for PostgreSQL + pgvector -->
        <dependency>
            <groupId>dev.langchain4j</groupId>
            <artifactId>langchain4j-pgvector</artifactId>
            <version>1.10.0-beta18</version>
        </dependency>

        <!-- 100% local ONNX embedding model (runs inside the JVM) -->
        <dependency>
            <groupId>dev.langchain4j</groupId>
            <artifactId>langchain4j-embeddings-all-minilm-l6-v2</artifactId>
            <version>1.10.0-beta18</version>
        </dependency>
```

> **Note on fat JARs:** If you package your app with `maven-shade-plugin`, keep `ServicesResourceTransformer` enabled. Both the PostgreSQL JDBC driver and the ONNX runtime rely on `META-INF/services` descriptors to register themselves at startup.

### 3. Creating a Sample Internal Knowledge Base

To prove our model isn't relying on pre-trained internet knowledge, let's create a `./docs/notes.txt` file containing fictional internal JVM diagnostic codes:

```text
# Internal JVM Runbook & Diagnostic Codes

Error Code JVM-9942: Connection Pool Exhaustion
Description: Internal error code JVM-9942 indicates a critical failure in the HikariCP database connection pool on the Porto Alegre primary cluster.
Resolution: Restart the connection pool worker threads and verify if active database sessions exceed the 200-connection threshold.

Error Code JVM-8810: Virtual Thread Pinning Detected
Description: Error JVM-8810 occurs when a Java 21 Virtual Thread gets pinned to its carrier platform thread inside a synchronized block during I/O operations.
Resolution: Replace synchronized blocks with java.util.concurrent.locks.ReentrantLock to restore non-blocking concurrency.

Error Code JVM-7731: G1GC Humongous Allocation Spike
Description: Code JVM-7731 is triggered when objects larger than 50% of a G1 region size are allocated directly into the Old Generation, causing frequent Full GC pauses.
Resolution: Increase the G1 heap region size using the JVM flag -XX:G1HeapRegionSize=16m and inspect large byte array allocations.
```

### 4. Wiring Ingestion and Retrieval in Java

Now we update `JvmDiagnosticsApp.java`. Notice how clean the upgrade is: we replace `AiServices.create()` with `AiServices.builder()` and plug in a `ContentRetriever`. Our HTTP handler and `Assistant` interface remain untouched.

```java
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.concurrent.Executors;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import dev.langchain4j.data.document.loader.FileSystemDocumentLoader;
import dev.langchain4j.data.document.splitter.DocumentSplitters;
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
import dev.langchain4j.store.embedding.EmbeddingStoreIngestor;
import dev.langchain4j.store.embedding.pgvector.PgVectorEmbeddingStore;

public class JvmDiagnosticsApp {

  interface Assistant {
    @SystemMessage("You are a helpful and concise technical assistant. Answer using only the provided context when relevant.")
    String chat(String userMessage);
  }

  private final Assistant assistant;

  public JvmDiagnosticsApp() {
    // 1. Local LLM runtime (llama.cpp container)
    ChatModel model = OpenAiChatModel.builder()
        .baseUrl("http://localhost:8000/v1")
        .apiKey("not-needed")
        .modelName("Phi-3-mini-4k-instruct")
        .maxTokens(300)
        .timeout(Duration.ofSeconds(60))
        .build();

    // 2. Local ONNX Embedding Model (runs on CPU inside the JVM)
    EmbeddingModel embeddingModel = new AllMiniLmL6V2EmbeddingModel();

    // 3. PostgreSQL + pgvector store (automatically creates extension & table)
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

    // 6. Bind LLM + ContentRetriever to our declarative interface
    this.assistant = AiServices.builder(Assistant.class)
        .chatModel(model)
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
        .documentSplitter(DocumentSplitters.recursive(300, 30))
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

> **Production tip:** Running `ingestDocuments()` inside the constructor is convenient for local demos, but restarting the app will insert duplicate vectors into PostgreSQL. In production, move ingestion to a dedicated `POST /ingest` endpoint or track document hashes in metadata to skip already-indexed files.

## Testing and Inspecting Vectors

Start the Java server from your project root so it locates `./docs`:

```bash
mvn compile exec:java
```

Now query the `/ask` endpoint about our internal error code:

```bash
curl -X POST http://localhost:9090/ask \
  -H "Content-Type: text/plain" \
  -d "What does error code JVM-9942 mean?"
```

Instead of hallucinating a generic answer, `Phi-3-mini` grounds its response directly in your private runbook:

```text
Error code JVM-9942 means "Connection Pool Exhaustion". It indicates a critical failure in the HikariCP database connection pool on the Porto Alegre primary cluster.
```

### Peeking Inside `pgvector` with Adminer

To see how LangChain4j partitioned your text, open `http://localhost:8080`, log in using `postgres-vector` as the server (`ai_user` / `ai_password` / `rag_db`), and inspect the `jvm_docs_embeddings` table.

You will see 7 rows (`index` `0` through `6`) containing:

* **`embedding_id`**: A generated UUID for each chunk.
* **`embedding`**: The 384 floating-point values computed by `AllMiniLmL6V2`.
* **`text`**: The split segment (for example, `index: 1` holds the description of `JVM-9942`, while `index: 2` holds its resolution).
* **`metadata`**: A JSONB object storing `file_name`, `absolute_directory_path`, and chunk `index`.

Notice how chunk sizing directly impacts retrieval quality: because `DocumentSplitters.recursive(300, 30)` split `JVM-9942`'s description and resolution into two adjacent 300-character segments, setting `.maxResults(3)` on our `ContentRetriever` ensures both pieces are retrieved together when a user asks how to fix the error.

## Final Thoughts

By combining in-JVM ONNX embeddings with `pgvector` and `llama.cpp`, you get a fully air-gapped RAG architecture using standard Java and PostgreSQL tooling. Your proprietary documents never leave your network, your unit economics remain fixed to your hardware, and your Java service stays simple enough to maintain without heavy AI frameworks.

In the next post, we will tackle CPU inference latency by upgrading our synchronous `/ask` endpoint to stream tokens in real time using Server-Sent Events (SSE) and LangChain4j's `StreamingChatModel`.
