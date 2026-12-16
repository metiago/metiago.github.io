---
title: "Zero-Token-Cost Ingestion: Asynchronous RAG Indexing and SHA-256 Deduplication with Java, Virtual Threads, and pgvector"
date: "2027-01-16"
excerpt: "Eliminate duplicate vectors and startup bottlenecks in your local Java RAG pipeline by moving document ingestion to an asynchronous POST /ingest endpoint backed by Virtual Threads and SHA-256 content hashing."
category: "engineering"
author: "Tiago"
draft: false
---

In the previous posts, we built a 100% private, zero-token-cost AI stack using Java, Virtual Threads, LangChain4j, in-JVM ONNX embeddings, PostgreSQL with `pgvector`, Server-Sent Events (SSE), and a local `Phi-3-mini` GGUF model running on CPU inside Docker via `llama.cpp`.

However, if you looked closely at the production note we left in the RAG article, there was a glaring operational flaw in that initial setup: **document ingestion ran synchronously inside the `JvmDiagnosticsApp` constructor**.

In a real-world engineering environment, indexing files at application startup creates three problems:

* **Duplicate vectors on every restart:** Every time the JVM restarts or scales horizontally, `EmbeddingStoreIngestor` re-chunks and re-inserts the exact same documents into `pgvector`, polluting similarity search results with identical rows.
* **Slow startup times:** Running ONNX CPU embeddings across hundreds of runbooks blocks the HTTP server from binding to port `9090` until ingestion finishes.
* **No way to update stale knowledge:** If an engineer updates a troubleshooting step in `./docs/notes.txt`, there is no clean mechanism to replace outdated chunks without wiping the entire database table.

In this guide, we will solve all three issues by decoupling ingestion into a dedicated, non-blocking **`POST /ingest`** endpoint powered by **Java Virtual Threads** and **SHA-256 content hashing**.

## Architecture: Async Ingestion with SHA-256 Change Detection

Instead of blindly ingesting files on boot, our service now starts immediately and exposes `POST /ingest` alongside `POST /ask`. When triggered, the ingestion pipeline follows a strict three-state deduplication check per file:

1. **Compute SHA-256 Fingerprint:** Before running text splitters or ONNX vectorization, Java computes a `SHA-256` digest of the raw document text (`java.security.MessageDigest`).
2. **Query Stored Hash in `pgvector`:** We check PostgreSQL's `metadata->>'file_hash'` field for an existing entry matching `file_name`.
3. **Branch by Content State:**
   * **`SKIPPED` (Hash matches):** The file has not changed since the last run. We skip splitting and embedding completely—saving CPU cycles and preventing duplicate vectors.
   * **`UPDATED` (Hash differs):** The file was modified. We delete its stale chunks via `embeddingStore.removeAll(...)` and re-index the updated content with the new `file_hash`.
   * **`INDEXED` (New file):** We attach `file_hash` to the document's `Metadata` (which LangChain4j automatically propagates to every split `TextSegment`) and ingest it into `pgvector`.

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant JavaApp as Java HTTP Server<br/>(Port 9090 + Virtual Threads)
    participant Worker as Async Ingestion Worker<br/>(CompletableFuture + Virtual Thread)
    participant PG as PostgreSQL + pgvector<br/>(jvm_docs_embeddings :5432)
    participant ONNX as Local Embedding Model<br/>(AllMiniLmL6V2 / ONNX)

    Client->>+JavaApp: POST /ingest
    JavaApp->>Worker: CompletableFuture.runAsync(..., virtualExecutor)
    JavaApp-->>-Client: HTTP 202 Accepted ("Ingestion job accepted")

    loop For each file in ./docs
        Worker->>Worker: Compute SHA-256 hash of file content
        Worker->>+PG: SELECT metadata->>'file_hash' WHERE file_name = ?
        PG-->>-Worker: Existing hash (or empty)

        alt Hash matches existingHash
            Worker->>Worker: SKIPPED (0 embeddings computed)
        else Hash changed
            Worker->>PG: removeAll(file_name == currentFile)
            Worker->>+ONNX: Embed updated chunks (384-dim)
            ONNX-->>-Worker: New vectors
            Worker->>PG: Insert updated chunks + new file_hash
        else New file
            Worker->>+ONNX: Embed chunks (384-dim)
            ONNX-->>-Worker: Vectors
            Worker->>PG: Insert chunks + file_hash
        end
    end
```
*Figure 1: Non-blocking POST /ingest pipeline with SHA-256 deduplication and atomic stale-chunk replacement.*

## Updating `JvmDiagnosticsApp.java`

Notice that this upgrade requires **zero new Maven dependencies** and **no preview flags**—it uses standard `CompletableFuture.runAsync` backed by `Executors.newVirtualThreadPerTaskExecutor()`, `AtomicBoolean` to prevent overlapping ingestion jobs, and LangChain4j's `MetadataFilterBuilder` to purge outdated segments when a file changes.

Update `JvmDiagnosticsApp.java`:

```java
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.time.Duration;
import java.util.HexFormat;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import dev.langchain4j.data.document.Document;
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
import dev.langchain4j.store.embedding.filter.MetadataFilterBuilder;
import dev.langchain4j.store.embedding.pgvector.PgVectorEmbeddingStore;

public class JvmDiagnosticsApp {

  interface Assistant {
    @SystemMessage("You are a helpful and concise technical assistant. Answer using only the provided context when relevant.")
    String chat(String userMessage);
  }

  private static final String JDBC_URL = "jdbc:postgresql://localhost:5432/rag_db";
  private static final String DB_USER = "ai_user";
  private static final String DB_PASS = "ai_password";
  private static final String TABLE_NAME = "jvm_docs_embeddings";

  private final Assistant assistant;
  private final EmbeddingModel embeddingModel;
  private final EmbeddingStore<TextSegment> embeddingStore;
  private final ExecutorService virtualExecutor = Executors.newVirtualThreadPerTaskExecutor();
  private final AtomicBoolean ingestionInProgress = new AtomicBoolean(false);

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
    this.embeddingModel = new AllMiniLmL6V2EmbeddingModel();

    // 3. PostgreSQL + pgvector store
    this.embeddingStore = PgVectorEmbeddingStore.builder()
        .host("localhost")
        .port(5432)
        .database("rag_db")
        .user(DB_USER)
        .password(DB_PASS)
        .table(TABLE_NAME)
        .dimension(embeddingModel.dimension()) // 384 dimensions
        .createTable(true)
        .build();

    // 4. Retriever querying pgvector
    ContentRetriever contentRetriever = EmbeddingStoreContentRetriever.builder()
        .embeddingStore(embeddingStore)
        .embeddingModel(embeddingModel)
        .maxResults(3)
        .minScore(0.4)
        .build();

    // 5. Bind LLM + ContentRetriever (no blocking ingestion in constructor!)
    this.assistant = AiServices.builder(Assistant.class)
        .chatModel(model)
        .contentRetriever(contentRetriever)
        .build();
  }

  public static void main(String[] args) throws IOException {
    var app = new JvmDiagnosticsApp();

    var server = HttpServer.create(new InetSocketAddress("0.0.0.0", 9090), 0);
    server.setExecutor(app.virtualExecutor);

    server.createContext("/ask", app::ask);
    server.createContext("/ingest", app::ingest);

    server.start();
    System.out.println("Server running at http://localhost:9090 (POST /ask, POST /ingest)");
  }

  private void ingest(HttpExchange exchange) throws IOException {
    if (!exchange.getRequestMethod().equals("POST")) {
      respond(exchange, 405, "Method not allowed. Use POST.");
      return;
    }

    // Prevents concurrent ingestion runs from colliding
    if (!ingestionInProgress.compareAndSet(false, true)) {
      respond(exchange, 409, "Ingestion is already running in the background.");
      return;
    }

    // Trigger asynchronous ingestion on a Java Virtual Thread
    CompletableFuture.runAsync(() -> {
      try {
        runDeduplicatedIngestion();
      } catch (Exception e) {
        System.err.println("Async ingestion failed: " + e.getMessage());
        e.printStackTrace();
      } finally {
        ingestionInProgress.set(false);
      }
    }, virtualExecutor);

    // Return 202 Accepted immediately without blocking the HTTP client
    respond(exchange, 202, "Ingestion job accepted and running asynchronously.");
  }

  private void runDeduplicatedIngestion() {
    String docsDir = System.getenv().getOrDefault("DOCS_PATH", "docs");
    Path docsPath = Path.of(docsDir).toAbsolutePath();

    if (!Files.isDirectory(docsPath)) {
      System.out.println("[Ingest] Docs folder not found at: " + docsPath);
      return;
    }

    var documents = FileSystemDocumentLoader.loadDocuments(docsPath);
    if (documents.isEmpty()) {
      System.out.println("[Ingest] No documents found to process.");
      return;
    }

    EmbeddingStoreIngestor ingestor = EmbeddingStoreIngestor.builder()
        .documentSplitter(DocumentSplitters.recursive(300, 30))
        .embeddingModel(embeddingModel)
        .embeddingStore(embeddingStore)
        .build();

    int indexed = 0, updated = 0, skipped = 0;

    for (Document doc : documents) {
      String fileName = doc.metadata().getString("file_name");
      String currentHash = sha256(doc.text());
      Optional<String> existingHash = findStoredFileHash(fileName);

      if (existingHash.isPresent() && existingHash.get().equals(currentHash)) {
        System.out.printf("[Ingest] SKIPPED (unchanged): %s [sha256=%s...]%n",
            fileName, currentHash.substring(0, 12));
        skipped++;
        continue;
      }

      if (existingHash.isPresent()) {
        // File content changed: remove stale chunks before re-indexing
        embeddingStore.removeAll(MetadataFilterBuilder.metadataKey("file_name").isEqualTo(fileName));
        updated++;
        System.out.printf("[Ingest] UPDATED (hash changed): %s%n", fileName);
      } else {
        indexed++;
        System.out.printf("[Ingest] INDEXED (new file): %s%n", fileName);
      }

      // Store the SHA-256 hash inside the document metadata so all split chunks inherit it
      doc.metadata().put("file_hash", currentHash);
      ingestor.ingest(doc);
    }

    System.out.printf("[Ingest] Finished -> Indexed: %d | Updated: %d | Skipped: %d%n",
        indexed, updated, skipped);
  }

  private Optional<String> findStoredFileHash(String fileName) {
    String sql = "SELECT metadata->>'file_hash' AS file_hash FROM " + TABLE_NAME
               + " WHERE metadata->>'file_name' = ? LIMIT 1";

    try (Connection conn = DriverManager.getConnection(JDBC_URL, DB_USER, DB_PASS);
         PreparedStatement ps = conn.prepareStatement(sql)) {
      ps.setString(1, fileName);
      try (ResultSet rs = ps.executeQuery()) {
        if (rs.next()) {
          return Optional.ofNullable(rs.getString("file_hash"));
        }
      }
    } catch (Exception e) {
      // Table may not exist yet on the very first run before PgVectorEmbeddingStore initializes it
      System.out.println("[Ingest] Could not query existing hashes (first run?): " + e.getMessage());
    }
    return Optional.empty();
  }

  private static String sha256(String content) {
    try {
      MessageDigest digest = MessageDigest.getInstance("SHA-256");
      byte[] hashBytes = digest.digest(content.getBytes(StandardCharsets.UTF_8));
      return HexFormat.of().formatHex(hashBytes);
    } catch (Exception e) {
      throw new RuntimeException("Failed to compute SHA-256 hash", e);
    }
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

### Why `HTTP 202 Accepted` + `AtomicBoolean`?

When a client triggers `POST /ingest`, returning **`202 Accepted`** immediately decouples the HTTP request lifecycle from CPU-heavy ONNX embedding generation. Meanwhile, `ingestionInProgress.compareAndSet(false, true)` acts as a lightweight lock—if someone accidentally fires two `POST /ingest` calls back-to-back, the second call safely receives **`409 Conflict`** instead of racing against the active job.

## Testing Idempotency and Updates End-to-End

Start the server from your project root (where `./docs` lives, or pass `DOCS_PATH=/your/path/docs`):

```bash
mvn clean compile exec:java
```

Notice that the server binds to port `9090` instantaneously without ingesting anything yet.

### 1. Initial Indexing (`INDEXED`)

Trigger the first ingestion job:

```bash
curl -i -X POST http://localhost:9090/ingest
```

The HTTP endpoint responds immediately:

```text
HTTP/1.1 202 Accepted
Content-type: text/plain; charset=UTF-8
Content-length: 51

Ingestion job accepted and running asynchronously.
```

In your Java console, the background Virtual Thread indexes `notes.txt`:

```text
[Ingest] INDEXED (new file): notes.txt
[Ingest] Finished -> Indexed: 1 | Updated: 0 | Skipped: 0
```

### 2. Re-Running Without Changes (`SKIPPED`)

Now trigger `POST /ingest` a second time—or restart the JVM completely and call `POST /ingest` again:

```bash
curl -X POST http://localhost:9090/ingest
```

Because `notes.txt` produces the exact same `SHA-256` digest stored in `metadata->>'file_hash'`, the pipeline skips vectorization completely:

```text
[Ingest] SKIPPED (unchanged): notes.txt [sha256=8f4a91c3e20b...]
[Ingest] Finished -> Indexed: 0 | Updated: 0 | Skipped: 1
```

If you inspect `jvm_docs_embeddings` in Adminer (`http://localhost:8080`), the row count remains fixed at **7 chunks**—zero duplicate vectors.

### 3. Modifying a Runbook (`UPDATED`)

Edit `./docs/notes.txt` (for example, changing the connection threshold for `JVM-9942` from `200` to `350` active sessions) and call `POST /ingest` again:

```text
[Ingest] UPDATED (hash changed): notes.txt
[Ingest] Finished -> Indexed: 0 | Updated: 1 | Skipped: 0
```

Querying `/ask` immediately reflects the updated runbook without any stale chunks left behind in `pgvector`.

## Production Considerations for Vector Indexing

* **Add a Functional Index on `file_name`:** As your knowledge base grows to thousands of files, querying `WHERE metadata->>'file_name' = ?` will trigger sequential scans on JSONB unless indexed. Create a B-tree expression index in PostgreSQL:
  ```sql
  CREATE INDEX IF NOT EXISTS idx_jvm_docs_file_name
  ON jvm_docs_embeddings ((metadata->>'file_name'));
  ```
* **Handle Deleted Source Files:** The loop above detects new, unchanged, and modified files in `./docs`. If files are regularly removed from your documentation folder, add a cleanup pass comparing active filenames on disk against `SELECT DISTINCT metadata->>'file_name' FROM jvm_docs_embeddings` to purge orphaned vectors.
* **Secure the `/ingest` Route:** In production, restrict `POST /ingest` behind an internal network rule, reverse-proxy IP allowlist, or API key header so external callers cannot trigger background CPU jobs.

## Final Thoughts

By moving document ingestion out of the constructor into an asynchronous `POST /ingest` endpoint backed by Virtual Threads and SHA-256 metadata hashes, our local Java RAG service is now idempotent, fast to boot, and safe to restart or re-index at any time—still with zero cloud dependencies and zero token costs.
