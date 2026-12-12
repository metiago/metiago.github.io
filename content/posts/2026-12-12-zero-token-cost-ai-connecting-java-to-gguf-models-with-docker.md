---
title: "Zero-Token-Cost AI: Connecting Java to GGUF Models with Docker"
date: "2026-12-12"
excerpt: "In this post, I will guide you through the steps to build your first AI web app using an open-source LLM, deploying it with Docker, and executing simple requests with LangChain4j."
category: "engineering"
author: "Tiago"
draft: false
---

Even though the cost per individual token is dropping, enterprise AI bills are surging because companies are shifting from flat-rate subscriptions to high-volume, token-based autonomous workflows.

A [McKinsey](https://mckinsey.com) survey found that 93% of organizations have exceeded their AI budgets, with spending nearly quadrupling as businesses move from isolated pilot programs to company-wide production.

Besides expenses, data privacy and compliance requirements directly compound the problem, forcing companies to pay a "privacy premium" on top of standard token usage. When businesses process sensitive customer data, proprietary code, or regulated records—especially under strict frameworks like Brazil's LGPD or Europe's GDPR—cheap public APIs are rarely an option.

Building an in-house system with Java, LangChain4j, and open-source models solves both the runaway token bill and the data privacy problem at the same time. Because your data stays strictly inside your own infrastructure and you replace unpredictable per-token API fees with predictable compute costs, you gain full control over compliance and unit economics.

## Architecture

The core components of this architecture include Java's built-in HTTP server API, LangChain4j, and the `Phi-3-mini-4k-instruct-q4.gguf` model running inside Docker via `llama.cpp`. While Java's `HttpServer` handles incoming web traffic, LangChain4j acts as the bridge between your Java code and the LLM runtime.

Additionally, the application leverages two of LangChain4j's strongest features:

* **Unified model abstraction (`ChatModel` & `OpenAiChatModel`):** LangChain4j lets us point `OpenAiChatModel` directly to `localhost:8000`. This makes it trivial to swap models later—such as switching to Qwen, Ollama, GPT-4, or Gemini—without rewriting your core application logic.
* **Declarative AI services:** Instead of manually building JSON payloads, managing HTTP calls to the LLM, and parsing responses, you simply define a clean Java interface (`Assistant`) annotated with `@SystemMessage`, and LangChain4j generates the implementation behind the scenes.

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant JavaApp as Java HTTP Server<br/>(Port 9090 + Virtual Threads)
    participant LC4J as LangChain4j<br/>(AiServices / OpenAiChatModel)
    participant Docker as Docker Container<br/>(llama.cpp Server :8000)
    participant Model as Phi-3-mini-4k<br/>(GGUF Q4 Model)

    Client->>+JavaApp: POST /ask (Plain text prompt)
    Note over JavaApp: Handled by a Virtual Thread
    JavaApp->>+LC4J: assistant.chat(prompt)
    Note over LC4J: Injects @SystemMessage &<br/>formats OpenAI-compatible JSON
    LC4J->>+Docker: POST /v1/chat/completions
    Docker->>+Model: Runs CPU inference
    Model-->>-Docker: Generated tokens
    Docker-->>-LC4J: HTTP 200 OK (JSON response)
    LC4J-->>-JavaApp: Extracted text string
    JavaApp-->>-Client: HTTP 200 OK (text/plain)
```
*Figure 1: Request flow between the Java HTTP server, LangChain4j, and the llama.cpp Docker container.*

## Building Components

To keep the infrastructure completely decoupled, we will split the setup into two main layers: the **LLM runtime container** (which serves the model over an OpenAI-compatible HTTP API) and the **Java application** (which exposes our `/ask` endpoint and communicates with the model via LangChain4j).

### 1. Downloading the GGUF Model

For CPU-based inference without a dedicated GPU, we need a compact, 4-bit quantized model in the **GGUF** format. Here, we use Microsoft's **Phi-3 Mini 4K Instruct** (`q4_k_m` quantization), which takes up roughly 2.2 GB of RAM.

Create a `./models` directory and download the weights directly from Hugging Face:

```bash
mkdir -p models
wget -O ./models/Phi-3-mini-4k-instruct-q4.gguf \
  https://huggingface.co
```

### 2. Serving the Model with `llama.cpp` and Docker

A `.gguf` file is just a static weights file—it does not include a web server. To expose it over HTTP, we use **llama.cpp**, a lightweight C/C++ inference runtime heavily optimized for CPU execution.

First, create a `Dockerfile` to compile `llama-server` with OpenBLAS support for faster matrix operations on the CPU:

```dockerfile
FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive

# Install build dependencies
RUN apt update && apt install -y \
    git cmake build-essential \
    curl wget \
    libopenblas-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Clone and build llama.cpp
RUN git clone https://github.com
WORKDIR /app/llama.cpp

RUN cmake -B build \
    -DLLAMA_BLAS=ON \
    -DLLAMA_BLAS_VENDOR=OpenBLAS \
    && cmake --build build --config Release -j$(nproc)

EXPOSE 8000

ENTRYPOINT ["./build/bin/llama-server"]
```

Build the Docker image:

```bash
docker build -t llama-pi .
```

Next, create a `docker-compose.yml` file to mount your local `./models` directory, allocate 4 CPU threads, and expose an OpenAI-compatible REST API on port `8000`:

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
```

Start the container in the background:

```bash
docker compose up -d
```

### 3. Configuring the Maven Project (`pom.xml`)

Our Java service targets **Java 21** (required for Virtual Threads) and relies on two core LangChain4j modules: `langchain4j` and `langchain4j-open-ai`. 

> **Pro tip for fat JARs:** Notice the `ServicesResourceTransformer` inside `maven-shade-plugin`. LangChain4j and Jackson rely heavily on Java SPI (`META-INF/services`) files—without merging them during packaging, your shaded JAR will fail at runtime when trying to instantiate the HTTP client or JSON parsers.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://apache.org"
         xmlns:xsi="http://w3.org"
         xsi:schemaLocation="http://apache.org http://apache.org">
    <modelVersion>4.0.0</modelVersion>

    <groupId>com.example</groupId>
    <artifactId>jvm-diagnostics-ai</artifactId>
    <version>1.0-SNAPSHOT</version>

    <properties>
        <maven.compiler.source>21</maven.compiler.source>
        <maven.compiler.target>21</maven.compiler.target>
        <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    </properties>

    <dependencies>
        <!-- LangChain4j Core -->
        <dependency>
            <groupId>dev.langchain4j</groupId>
            <artifactId>langchain4j</artifactId>
            <version>1.10.0</version>
        </dependency>

        <!-- OpenAI-compatible client for our local llama-api container -->
        <dependency>
            <groupId>dev.langchain4j</groupId>
            <artifactId>langchain4j-open-ai</artifactId>
            <version>1.10.0</version>
        </dependency>

        <!-- Simple logger to avoid SLF4J warnings in the console -->
        <dependency>
            <groupId>org.slf4j</groupId>
            <artifactId>slf4j-simple</artifactId>
            <version>2.0.16</version>
        </dependency>
    </dependencies>

    <build>
        <plugins>
            <plugin>
                <groupId>org.codehaus.mojo</groupId>
                <artifactId>exec-maven-plugin</artifactId>
                <version>3.5.0</version>
                <configuration>
                    <mainClass>JvmDiagnosticsApp</mainClass>
                </configuration>
            </plugin>
            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-shade-plugin</artifactId>
                <version>3.6.0</version>
                <executions>
                    <execution>
                        <phase>package</phase>
                        <goals>
                            <goal>shade</goal>
                        </goals>
                        <configuration>
                            <transformers>
                                <!-- Sets the main class for java -jar -->
                                <transformer implementation="org.apache.maven.plugins.shade.resource.ManifestResourceTransformer">
                                    <mainClass>JvmDiagnosticsApp</mainClass>
                                </transformer>
                                <!-- Merges essential SPI files for LangChain4j and Jackson -->
                                <transformer implementation="org.apache.maven.plugins.shade.resource.ServicesResourceTransformer"/>
                            </transformers>
                            <!-- Removes digital signatures from external dependencies to prevent SecurityException -->
                            <filters>
                                <filter>
                                    <artifact>*:*</artifact>
                                    <excludes>
                                        <exclude>META-INF/*.SF</exclude>
                                        <exclude>META-INF/*.DSA</exclude>
                                        <exclude>META-INF/*.RSA</exclude>
                                    </excludes>
                                </filter>
                            </filters>
                        </configuration>
                    </execution>
                </executions>
            </plugin>
        </plugins>
    </build>
</project>
```

### 4. Building the Java HTTP Server with LangChain4j

Now that our local LLM endpoint is running at `http://localhost:8000/v1`, we can connect our Java backend to it.

Instead of pulling in a heavy web framework, this implementation uses Java's built-in `com.sun.net.httpserver.HttpServer` paired with **Virtual Threads** (`Executors.newVirtualThreadPerTaskExecutor()`). Because LLM inference on a CPU is an I/O-bound operation that can take several seconds per request, Virtual Threads ensure our server can handle concurrent requests without blocking platform threads:

```java
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.Executors;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

import dev.langchain4j.model.chat.ChatModel;
import dev.langchain4j.model.openai.OpenAiChatModel;
import dev.langchain4j.service.AiServices;
import dev.langchain4j.service.SystemMessage;

public class JvmDiagnosticsApp {

  interface Assistant {
    @SystemMessage("You are a helpful and concise technical assistant.")
    String chat(String userMessage);
  }

  private final Assistant assistant;

  public JvmDiagnosticsApp() {
    ChatModel model = OpenAiChatModel.builder()
        .baseUrl("http://localhost:8000/v1")
        .apiKey("not-needed")
        .modelName("Phi-3-mini-4k-instruct")
        .maxTokens(300)
        .timeout(Duration.ofSeconds(60))
        .build();

    this.assistant = AiServices.create(Assistant.class, model);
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

## Running and Testing End-to-End

With the `llama-api` Docker container running on port `8000`, start your Java application using Maven:

```bash
mvn compile exec:java
```

Or package it into an executable fat JAR and run it directly:

```bash
mvn clean package
java -jar target/jvm-diagnostics-ai-1.0-SNAPSHOT.jar
```

Now, send a plain-text `POST` request to your Java API on port `9090`:

```bash
curl -X POST http://localhost:9090/ask \
  -H "Content-Type: text/plain" \
  -d "Explain what a JVM Virtual Thread is in two sentences."
```

Your Java app will forward the prompt through LangChain4j to the llama.cpp container, run inference locally on CPU using Phi-3-mini-4k-instruct, and return the plain-text answer—with zero external API calls and zero token costs.

## Final Thoughts

Running your own open-source GGUF models behind a Java service doesn't mean replacing every cloud LLM in your stack. Instead, it gives you a private, predictable, and cost-free baseline for internal tools, data-sensitive workflows, and rapid prototyping—while LangChain4j keeps the door open to swap models whenever your requirements evolve.

In the upcoming articles, we’ll break down the best real-world use cases for RAG and walk through how to build an application from scratch.
