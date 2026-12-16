---
title: "Zero-Token-Cost Memory: Adding Persistent Multi-Session Chat to Local Java with PostgreSQL and LangChain4j"
date: "2027-01-06"
excerpt: "Learn how to evolve your stateless local Java AI service into a multi-session conversational assistant using LangChain4j's ChatMemoryStore, MessageWindowChatMemory, and PostgreSQL JSONB persistence."
category: "engineering"
author: "Tiago"
draft: false
---

In the previous three posts, we built a 100% private, zero-token-cost AI stack combining Java 21, Virtual Threads, LangChain4j, local ONNX embeddings, PostgreSQL with `pgvector`, Server-Sent Events (SSE), and a local `Phi-3-mini` GGUF model running on CPU inside Docker via `llama.cpp`.

While our service can answer private questions and stream tokens in real time, it still suffers from a major limitation: **it is completely stateless**. Every request to `POST /ask` is treated as an isolated interaction. If a user asks *"What does error code JVM-9942 mean?"* and immediately follows up with *"How do I fix it?"*, the model has no memory of the previous turn.

Adding conversational memory to a local CPU-bound model requires careful engineering. Unlike cloud models with 128K or 1M token context windows, `Phi-3-mini-4k-instruct` operates within a strict **4,096-token limit**, and longer prompts directly increase CPU prefill latency. To build a fast, production-ready multi-user assistant, we need two things:

* **Session isolation:** Separate conversation histories keyed by a unique `sessionId`.
* **Sliding window persistence:** A database-backed memory store that retains only the most recent *N* messages so we never overflow the 4K context window or slow down CPU inference.

## Architecture: Persistent Chat Memory with PostgreSQL

Instead of introducing Redis or another external cache, we can reuse the exact same `postgres-vector` container (`pgvector/pgvector:pg16`) from our existing `docker-compose.yml` setup to store serialized conversation histories in a `JSONB` column.

LangChain4j makes this clean through three abstractions:

* **`@MemoryId` & `@UserMessage`:** Annotating our `Assistant` interface method tells LangChain4j which parameter identifies the conversation session and which parameter carries the user's current prompt.
* **`MessageWindowChatMemory`:** A sliding-window memory implementation that automatically evicts older messages once `maxMessages` is reached, keeping prompt size predictable for our local CPU.
* **`ChatMemoryStore`:** A persistence interface with three methods (`getMessages`, `updateMessages`, and `deleteMessages`) that we implement using standard JDBC and LangChain4j's built-in `ChatMessageSerializer` / `ChatMessageDeserializer`.

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant JavaApp as Java HTTP Server<br/>(Port 9090 + Virtual Threads)
    participant PG as PostgreSQL<br/>(chat_memory table :5432)
    participant LC4J as LangChain4j AiServices<br/>(MessageWindowChatMemory)
    participant Docker as llama.cpp Container<br/>(Phi-3-mini :8000)

    Client->>+JavaApp: POST /ask {"sessionId": "dev-tiago-01", "message": "..."}
    JavaApp->>+LC4J: assistant.chat(sessionId, message)
    LC4J->>+PG: getMessages("dev-tiago-01")
    PG-->>-LC4J: Prior JSONB messages (up to window limit)
    Note over LC4J: Appends @SystemMessage + history + new @UserMessage
    LC4J->>+Docker: POST /v1/chat/completions
    Docker-->>-LC4J: Context-aware response
    LC4J->>+PG: updateMessages("dev-tiago-01", updatedWindow)
    PG-->>-LC4J: Upsert confirmed
    LC4J-->>-JavaApp: Extracted text response
    JavaApp-->>-Client: HTTP 200 OK (text/plain)
```
*Figure 1: Multi-session conversational flow using LangChain4j's MessageWindowChatMemory and PostgreSQL JSONB persistence.*

## Updating `JvmDiagnosticsApp.java` for Stateful Conversations

To keep the focus strictly on memory management and persistence, the implementation below isolates the `ChatMemoryStore` and `@MemoryId` wiring (which you can combine with the RAG and SSE patterns from the previous posts).

Notice that we do not need any new Maven dependencies: `langchain4j` already includes Jackson (`ObjectMapper`) for parsing our JSON request payload, and the PostgreSQL JDBC driver is already available from our previous `pgvector` setup (or via `org.postgresql:postgresql`).

Update `JvmDiagnosticsApp.java`:

```java
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.Executors;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import dev.langchain4j.data.message.ChatMessage;
import dev.langchain4j.data.message.ChatMessageDeserializer;
import dev.langchain4j.data.message.ChatMessageSerializer;
import dev.langchain4j.memory.chat.ChatMemoryProvider;
import dev.langchain4j.memory.chat.MessageWindowChatMemory;
import dev.langchain4j.model.chat.ChatModel;
import dev.langchain4j.model.openai.OpenAiChatModel;
import dev.langchain4j.service.AiServices;
import dev.langchain4j.service.MemoryId;
import dev.langchain4j.service.SystemMessage;
import dev.langchain4j.service.UserMessage;
import dev.langchain4j.store.memory.chat.ChatMemoryStore;

public class JvmDiagnosticsApp {

  // Simple DTO to receive sessionId and message in the JSON payload
  record ChatRequest(String sessionId, String message) {}

  interface Assistant {
    @SystemMessage("""
        You are a helpful and concise technical assistant.
        Use the conversation history to resolve follow-up questions accurately.
        """)
    String chat(@MemoryId String sessionId, @UserMessage String userMessage);
  }

  private final Assistant assistant;
  private final ObjectMapper objectMapper = new ObjectMapper();

  public JvmDiagnosticsApp() {
    // 1. Local LLM runtime (llama.cpp container)
    ChatModel model = OpenAiChatModel.builder()
        .baseUrl("http://localhost:8000/v1")
        .apiKey("not-needed")
        .modelName("Phi-3-mini-4k-instruct")
        .maxTokens(300)
        .timeout(Duration.ofSeconds(60))
        .build();

    // 2. Persistent store using the same PostgreSQL container from previous posts
    ChatMemoryStore memoryStore = new PostgresChatMemoryStore(
        "jdbc:postgresql://localhost:5432/rag_db",
        "ai_user",
        "ai_password"
    );

    // 3. Sliding window of 6 messages per session to stay well within Phi-3's 4K token limit
    ChatMemoryProvider memoryProvider = memoryId -> MessageWindowChatMemory.builder()
        .id(memoryId)
        .maxMessages(6)
        .chatMemoryStore(memoryStore)
        .build();

    // 4. AiServices automatically handles loading, updating, and pruning chat history
    this.assistant = AiServices.builder(Assistant.class)
        .chatModel(model)
        .chatMemoryProvider(memoryProvider)
        .build();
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

      String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
      ChatRequest request = objectMapper.readValue(body, ChatRequest.class);

      if (request.sessionId() == null || request.sessionId().isBlank()
          || request.message() == null || request.message().isBlank()) {
        respond(exchange, 400, "Both 'sessionId' and 'message' are required.");
        return;
      }

      System.out.printf("[%s] Prompt: %s%n", request.sessionId(), request.message());

      String aiResponse = assistant.chat(request.sessionId(), request.message());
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

  /**
   * JDBC implementation of ChatMemoryStore persisting serialized history as JSONB in PostgreSQL.
   */
  static class PostgresChatMemoryStore implements ChatMemoryStore {

    private final String jdbcUrl;
    private final String user;
    private final String password;

    public PostgresChatMemoryStore(String jdbcUrl, String user, String password) {
      this.jdbcUrl = jdbcUrl;
      this.user = user;
      this.password = password;
      initTable();
    }

    private Connection getConnection() throws SQLException {
      return DriverManager.getConnection(jdbcUrl, user, password);
    }

    private void initTable() {
      String sql = """
          CREATE TABLE IF NOT EXISTS chat_memory (
              session_id VARCHAR(255) PRIMARY KEY,
              messages_json JSONB NOT NULL,
              updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
          )
          """;
      try (Connection conn = getConnection(); Statement stmt = conn.createStatement()) {
        stmt.execute(sql);
      } catch (SQLException e) {
        throw new RuntimeException("Failed to initialize chat_memory table", e);
      }
    }

    @Override
    public List<ChatMessage> getMessages(Object memoryId) {
      String sql = "SELECT messages_json FROM chat_memory WHERE session_id = ?";
      try (Connection conn = getConnection(); PreparedStatement ps = conn.prepareStatement(sql)) {
        ps.setString(1, memoryId.toString());
        try (ResultSet rs = ps.executeQuery()) {
          if (rs.next()) {
            String json = rs.getString("messages_json");
            return ChatMessageDeserializer.messagesFromJson(json);
          }
        }
      } catch (SQLException e) {
        throw new RuntimeException("Failed to load chat memory for session: " + memoryId, e);
      }
      return Collections.emptyList();
    }

    @Override
    public void updateMessages(Object memoryId, List<ChatMessage> messages) {
      String json = ChatMessageSerializer.messagesToJson(messages);
      String sql = """
          INSERT INTO chat_memory (session_id, messages_json, updated_at)
          VALUES (?, ?::jsonb, CURRENT_TIMESTAMP)
          ON CONFLICT (session_id)
          DO UPDATE SET messages_json = EXCLUDED.messages_json, updated_at = CURRENT_TIMESTAMP
          """;
      try (Connection conn = getConnection(); PreparedStatement ps = conn.prepareStatement(sql)) {
        ps.setString(1, memoryId.toString());
        ps.setString(2, json);
        ps.executeUpdate();
      } catch (SQLException e) {
        throw new RuntimeException("Failed to update chat memory for session: " + memoryId, e);
      }
    }

    @Override
    public void deleteMessages(Object memoryId) {
      String sql = "DELETE FROM chat_memory WHERE session_id = ?";
      try (Connection conn = getConnection(); PreparedStatement ps = conn.prepareStatement(sql)) {
        ps.setString(1, memoryId.toString());
        ps.executeUpdate();
      } catch (SQLException e) {
        throw new RuntimeException("Failed to delete chat memory for session: " + memoryId, e);
      }
    }
  }
}
```

## Testing Multi-Turn Conversations with `curl`

With both Docker containers (`llama-api` and `postgres-vector`) running, start your Java server:

```bash
mvn clean compile exec:java
```

Now send two sequential requests sharing the same `sessionId` (`"dev-tiago-01"`). In the first message, we establish context; in the second, we ask a follow-up question without repeating any details:

```bash
$ curl -X POST http://localhost:9090/ask \
  -H "Content-Type: application/json" \
  -d '{"sessionId": "dev-tiago-01", "message": "I am debugging a Java 21 app running with G1GC and 4GB heap."}'

Sure, I'd be happy to help you debug your Java 21 application running with G1GC and a 4GB heap. Here are some steps to follow:

1. Check the G1GC logs: The G1GC logs in the `gc.log` file can provide valuable information about garbage collection issues, such as long pause times.
2. Examine heap usage: Analyze memory usage patterns and identify possible memory leaks. You can use tools like VisualVM, YourKit, or JProfiler to monitor the application's heap usage.
3. Review G1GC configuration: Verify that the G1GC parameters are correctly set in your Java configuration files, such as `application.cfg` or `java.util.properties`.
...

$ curl -X POST http://localhost:9090/ask \
  -H "Content-Type: application/json" \
  -d '{"sessionId": "dev-tiago-01", "message": "Which garbage collector and heap size did I just mention?"}'

You mentioned a Java 21 application running with G1GC (Garbage-First Garbage Collector) and using a 4GB heap size.
```

Even if you restart the Java process completely (`Ctrl+C` followed by `mvn exec:java`), sending another request with `"sessionId": "dev-tiago-01"` will immediately reload the conversation state from PostgreSQL.

### Inspecting Serialized Memory in Adminer

Just like we inspected our vector embeddings in the previous post, you can open Adminer at `http://localhost:8080` (`postgres-vector` / `ai_user` / `ai_password` / `rag_db`) and select the `chat_memory` table.

For row `dev-tiago-01`, the `messages_json` column stores a clean JSON array managed by `ChatMessageSerializer`:

* `SYSTEM`: Your `@SystemMessage` instructions (always preserved at the start of the window by `MessageWindowChatMemory`).
* `USER`: `"I am debugging a Java 21 app running with G1GC and 4GB heap."`
* `AI`: The model's troubleshooting checklist.
* `USER`: `"Which garbage collector and heap size did I just mention?"`
* `AI`: `"You mentioned a Java 21 application running with G1GC (Garbage-First Garbage Collector) and using a 4GB heap size."`

## Production Considerations for Local Chat Memory

* **Sizing `maxMessages` for CPU Latency:** Every message kept in `MessageWindowChatMemory` is re-sent to `llama.cpp` on the next turn. Keeping `maxMessages` between `6` and `10` (3 to 5 user/assistant turns) prevents prompt evaluation times from creeping up on CPU while leaving plenty of token budget for RAG context and model responses.
* **Connection Pooling:** The example above opens a direct JDBC connection via `DriverManager` for clarity. In high-concurrency production deployments with Java 21 Virtual Threads, wrap your `DataSource` with **HikariCP** so database connections are reused efficiently without pinning carrier threads.
* **Session Expiration (TTL):** Since `chat_memory` includes an `updated_at` timestamp, you can schedule a lightweight periodic cleanup query (e.g., deleting sessions older than 24 hours) to prevent unbounded table growth.

## Final Thoughts

By implementing LangChain4j's `ChatMemoryStore` on top of PostgreSQL `JSONB`, we gave our local Java AI assistant persistent, multi-user conversational memory without adding new infrastructure or external dependencies—keeping our stack private, predictable, and 100% free of per-token API bills.
