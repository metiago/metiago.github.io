---
title: "Virtual Threads Don't Scale Your Database: Benchmarking HikariCP Starvation, External I/O in Transactions, and Semaphore Backpressure"
date: 2027-01-21
tags: ["engineering", "java", "virtual-threads", "hikaricp", "postgresql", "k6", "performance"]
author: Tiago
---

Java Virtual Threads (Project Loom) fundamentally changed how we think about JVM concurrency. By decoupling Java threads from OS carrier threads, spinning up tens of thousands of concurrent tasks is practically free in both CPU and memory.

That cheap concurrency, however, introduces a subtle architectural trap: **Virtual Threads remove the accidental backpressure that platform thread pools used to provide.**

In a traditional thread-per-request server (like Tomcat with a 200-thread pool), incoming traffic naturally queued at the HTTP connector before reaching downstream dependencies. With `Executors.newVirtualThreadPerTaskExecutor()`, your application can accept thousands of concurrent requests effortlessly—and slam all of them straight into a finite resource sitting behind it, such as a **20-connection HikariCP database pool**.

In this lab note, we build a standalone **Java 25** HTTP server (`JvmDiagnosticsApp`) backed by **HikariCP** and **PostgreSQL**, benchmark three distinct concurrency patterns with **k6**, and measure how Virtual Threads behave when the database becomes the bottleneck:

- **Failure Mode 1 (`/naive`):** Unbounded virtual threads causing connection pool starvation and queue pile-up.
- **Failure Mode 2 (`/chatty-tx`):** Holding a database connection open across slow external I/O (what happens under the hood when an HTTP or LLM call lives inside `@Transactional`).
- **Failure Mode 3 (`/backpressure`):** Protecting the connection pool with explicit `Semaphore` admission control and fail-fast `429 Too Many Requests` load shedding.

---

## Architecture & Why the Pool Saturates

Think of your connection pool like a supermarket with **20 checkout lanes** (`maximumPoolSize = 20`).

If each customer takes **50 ms** (`SELECT pg_sleep(0.05)`) to check out, one lane can serve **20 customers per second**. Across all 20 lanes, the store's absolute physical ceiling is **400 requests per second**—regardless of how many virtual threads you put in the building.

When k6 sends **600 req/s** at the server, **200 requests every second have nowhere to go**. In a traditional platform-thread server, those extra requests would eventually hit Tomcat's max-threads limit and get rejected at the door. With Virtual Threads, spinning up a parked thread costs almost nothing—so the JVM happily lines up thousands of waiting requests inside HikariCP's `getConnection()` queue until `connectionTimeout` (2,000 ms) blows up.

```mermaid
flowchart LR
    Client["k6 Load Generator
(600 req/s)"] --> VT["JDK HttpServer
newVirtualThreadPerTaskExecutor()
(Unbounded Concurrency)"]

    subgraph WithoutBackpressure["1. Naive & 2. External I/O in TX (Queue Pile-Up)"]
        VT -->|"Thousands of parked VTs"| WaitQ["HikariCP Wait Queue
(connectionTimeout = 2000ms)"]
        WaitQ -->|"2000ms later"| Err503["503 Service Unavailable"]
    end

    subgraph WithBackpressure["3. Semaphore Backpressure (Fail-Fast)"]
        VT -->|"tryAcquire(200ms)"| Sem["Semaphore(25)
Admission Gate"]
        Sem -->|"Rejected in ~200ms"| Err429["429 Too Many Requests"]
        Sem -->|"Max 25 in-flight"| Pool["HikariCP Pool
(20 Connections)"]
    end

    Pool --> PG[("PostgreSQL
pg_sleep(0.05)")]
```

---

## The Experimental Setup (`JvmDiagnosticsApp`)

To isolate JVM and connection pool behavior without framework overhead, we use JDK's built-in `HttpServer` configured with `Executors.newVirtualThreadPerTaskExecutor()` and a fixed 20-connection HikariCP pool (`connectionTimeout = 2000ms`):

```java
public class JvmDiagnosticsApp {

    private final HikariDataSource dataSource;
    // Slightly larger than pool size (20) to allow brief queuing without pile-up
    private final Semaphore dbSemaphore = new Semaphore(25);

    public JvmDiagnosticsApp() {
        HikariConfig config = new HikariConfig();
        config.setJdbcUrl("jdbc:postgresql://localhost:5432/vt_lab");
        config.setUsername("lab_user");
        config.setPassword("lab_password");
        config.setMaximumPoolSize(20);
        config.setMinimumIdle(20);
        config.setConnectionTimeout(2000); // Fail after 2s waiting for a connection
        config.setRegisterMbeans(true);

        this.dataSource = new HikariDataSource(config);
    }

    public static void main(String[] args) throws IOException {
        var app = new JvmDiagnosticsApp();

        var server = HttpServer.create(new InetSocketAddress("0.0.0.0", 8080), 0);
        server.setExecutor(Executors.newVirtualThreadPerTaskExecutor());

        server.createContext("/naive", app::naiveQuery);
        server.createContext("/chatty-tx", app::chattyTransaction);
        server.createContext("/backpressure", app::backpressureQuery);
        server.createContext("/metrics", app::poolMetrics);

        server.start();
        System.out.println("Running at http://localhost:8080");
    }
    // ...
}
```

The `/metrics` endpoint exposes `HikariPoolMXBean` gauges (`hikari_active_connections`, `hikari_idle_connections`, `hikari_awaiting_threads`, and `hikari_total_connections`) in Prometheus format so we can observe queue buildup live during load tests.

---

## Failure Mode 1: Naive Unbounded Virtual Threads (`/naive`)

### What Happens

Every incoming HTTP request spawns a Virtual Thread and immediately calls `dataSource.getConnection()`. At **600 req/s** against a **400 req/s** pool, the wait queue saturates within seconds:

```java
// 1. Unbounded virtual threads hitting a 20-connection pool
private void naiveQuery(HttpExchange exchange) throws IOException {
    try (Connection conn = dataSource.getConnection();
         PreparedStatement ps = conn.prepareStatement("SELECT pg_sleep(0.05)")) {
        ps.execute();
        respond(exchange, 200, "ok");
    } catch (SQLException e) {
        respond(exchange, 503, "Pool timeout: " + e.getMessage());
    }
}
```

### Benchmark Impact

- **Throughput vs. Latency collapse:** Even though **6,700 requests** eventually succeeded with `200 OK`, their **p50 latency jumped from 50 ms to 1,958.8 ms** (`p99 = 2,050.5 ms`).
- **Living on the edge of timeout:** Every successful request sat in HikariCP's queue for ~1.95 seconds and got lucky milliseconds before the 2,000 ms `connectionTimeout` fired.
- **Slow failures:** The remaining **1,301 requests** waited the full 2 seconds before failing with `503 Service Unavailable`—burning client threads and sockets only to return an error.

---

## Failure Mode 2: Holding Connections Across External I/O (`/chatty-tx`)

### What Happens

In production, developers rarely call `dataSource.getConnection()` manually and put an HTTP call in the middle. Instead, **declarative `@Transactional` proxies do it silently**.

When a service method is annotated with `@Transactional` and calls a payment gateway, REST API, or LLM endpoint between two repository calls, Spring's `TransactionInterceptor` checks out a JDBC connection at method entry and keeps it pinned until the remote network call finishes and the transaction commits. While the external API responds, PostgreSQL sits completely idle—yet that pool slot is unavailable to any other request.

To reproduce this exact long-running transaction behavior explicitly, we run a 50 ms query followed by a **200 ms external I/O delay** (`Thread.sleep(200)`) inside an open transaction, while lowering the incoming k6 arrival rate to just **150 req/s**:

```java
// 2. Holding a DB connection open across slow external I/O (e.g., LLM/REST call)
private void chattyTransaction(HttpExchange exchange) throws IOException {
    try (Connection conn = dataSource.getConnection()) {
        conn.setAutoCommit(false);
        try (PreparedStatement ps = conn.prepareStatement("SELECT pg_sleep(0.05)")) {
            ps.execute();
        }
        // Simulates calling an external API while the transaction/connection is still open!
        Thread.sleep(200);
        conn.commit();
        respond(exchange, 200, "ok");
    } catch (Exception e) {
        respond(exchange, 503, "Error: " + e.getMessage());
    }
}
```

### Benchmark Impact

- **Silent capacity collapse:** Holding each checkout lane for **250 ms** instead of **50 ms** cuts the pool's real-world capacity by **5x**—from **400 req/s down to just 80 req/s**.
- **Even light traffic melts the pool:** At just **150 req/s** (a quarter of Scenario 1's load), **p50 latency hit 2,234.2 ms** (~2,000 ms waiting for a connection + ~250 ms executing) and **33% of all requests (671 out of 2,031)** timed out with `503`.
- **The fix:** Never hold a JDBC connection across network I/O. Fetch data, close the connection, perform the REST/LLM call, and open a short transaction to persist the result—or use the **Transactional Outbox** pattern for asynchronous workflows.

---

## Failure Mode 3: Explicit Semaphore Backpressure (`/backpressure`)

### What Happens

If your database pool can only execute 20 concurrent queries, letting 2,000 Virtual Threads pile up in front of it helps nobody. Instead, we place a **`Semaphore(25)`** in front of `dataSource.getConnection()`—allowing 20 threads active on the pool plus a tiny 5-slot buffer to absorb micro-bursts.

If a Virtual Thread cannot acquire a permit within **200 ms**, it sheds load immediately with **`429 Too Many Requests`**:

```java
// 3. Explicit backpressure protecting the connection pool
private void backpressureQuery(HttpExchange exchange) throws IOException {
    boolean acquired = false;
    try {
        acquired = dbSemaphore.tryAcquire(200, TimeUnit.MILLISECONDS);
        if (!acquired) {
            respond(exchange, 429, "Too Many Requests - Shedding load early");
            return;
        }

        try (Connection conn = dataSource.getConnection();
             PreparedStatement ps = conn.prepareStatement("SELECT pg_sleep(0.05)")) {
            ps.execute();
            respond(exchange, 200, "ok");
        }
    } catch (Exception e) {
        respond(exchange, 503, "Error: " + e.getMessage());
    } finally {
        if (acquired) {
            dbSemaphore.release();
        }
    }
}
```

### Benchmark Impact

- **7x–8x latency recovery under identical 600 req/s load:** For the **6,005 accepted requests**, **p50 dropped from 1,958.8 ms to 249.9 ms**, and **p99 dropped from 2,050.5 ms to 284.4 ms** (with a max latency of just 320.5 ms).
- **Zero `503` pool timeouts:** HikariCP never starved because concurrency at the pool boundary was strictly bounded to 25 threads.
- **Fast, clean load shedding:** The **2,996 excess requests** were rejected cleanly with `429` in ~200 ms instead of hanging for 2,000 ms, allowing upstream API gateways or clients to retry with backoff or degrade gracefully.

---

## k6 Benchmark Script & Results

We use k6's `constant-arrival-rate` executor to run each scenario sequentially for 15 seconds, tracking `success_latency_ms` separately from `error_latency_ms`:

```javascript
import http from 'k6/http';
import { check } from 'k6';
import { Trend, Counter } from 'k6/metrics';

const successLatency = new Trend('success_latency_ms', true);
const errorLatency = new Trend('error_latency_ms', true);
const statusCounter = new Counter('http_status_breakdown');

export const options = {
  thresholds: {
    'success_latency_ms{scenario:1_naive}': ['p(95)<10000'],
    'success_latency_ms{scenario:2_chatty_tx}': ['p(95)<10000'],
    'success_latency_ms{scenario:3_backpressure}': ['p(95)<10000'],
    'error_latency_ms{scenario:1_naive}': ['avg<10000'],
    'error_latency_ms{scenario:2_chatty_tx}': ['avg<10000'],
    'error_latency_ms{scenario:3_backpressure}': ['avg<10000'],
  },
  scenarios: {
    naive_pool_starvation: {
      executor: 'constant-arrival-rate',
      rate: 600,
      timeUnit: '1s',
      duration: '15s',
      preAllocatedVUs: 200,
      maxVUs: 2000,
      exec: 'hitNaive',
      startTime: '0s',
    },
    chatty_transaction: {
      executor: 'constant-arrival-rate',
      rate: 150,
      timeUnit: '1s',
      duration: '15s',
      preAllocatedVUs: 100,
      maxVUs: 1000,
      exec: 'hitChattyTx',
      startTime: '18s',
    },
    semaphore_backpressure: {
      executor: 'constant-arrival-rate',
      rate: 600,
      timeUnit: '1s',
      duration: '15s',
      preAllocatedVUs: 200,
      maxVUs: 2000,
      exec: 'hitBackpressure',
      startTime: '36s',
    },
  },
};

const BASE_URL = 'http://localhost:8080';

function runRequest(path, scenarioTag) {
  const res = http.get(`${BASE_URL}${path}`, {
    tags: { scenario: scenarioTag },
    timeout: '5s',
  });

  statusCounter.add(1, { scenario: scenarioTag, status: String(res.status) });

  if (res.status === 200) {
    successLatency.add(res.timings.duration, { scenario: scenarioTag });
  } else {
    errorLatency.add(res.timings.duration, { scenario: scenarioTag });
  }

  check(res, { 'status is 200': (r) => r.status === 200 });
}

export function hitNaive() { runRequest('/naive', '1_naive'); }
export function hitChattyTx() { runRequest('/chatty-tx', '2_chatty_tx'); }
export function hitBackpressure() { runRequest('/backpressure', '3_backpressure'); }
```

### Benchmark Summary

| Scenario | Target Load | 200 OK | 429 / 503 Errors | p50 (Success) | p95 (Success) | p99 (Success) | Max (Success) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. Naive (Unbounded VTs)** | 600 req/s | 6,700 | 1,301 (`503`) | 1958.8ms | 2047.9ms | 2050.5ms | 2051.9ms |
| **2. External I/O in TX (+200ms)** | 150 req/s | 1,360 | 671 (`503`) | 2234.2ms | 2244.0ms | 2249.6ms | 2251.7ms |
| **3. Semaphore Backpressure** | 600 req/s | 6,005 | 2,996 (`429`) | **249.9ms** | **275.5ms** | **284.4ms** | **320.5ms** |

*(Note: In Scenario 1, total completed requests were 8,001 out of 9,000 scheduled because k6 hit its `maxVUs: 2000` ceiling while Virtual Threads were stalled for 2 seconds inside HikariCP. In Scenario 3, fail-fast `429` responses freed VUs within 200 ms, allowing k6 to sustain the full 9,001 request rate.)*

---

## Conclusion & Architecture Decision Matrix

Virtual Threads make application-tier I/O scale effortlessly, which means **your database connection pool is now your primary concurrency boundary**. Without explicit admission control, cheap threads simply turn into expensive, high-latency wait queues.

Use the matrix below when protecting finite downstream resources in Virtual Thread services:

| Bottleneck Pattern | Symptom in Production | Recommended Fix | Rule of Thumb |
| :--- | :--- | :--- | :--- |
| **Traffic spikes exceeding DB pool capacity** | `hikari_awaiting_threads` spikes; p99 latency converges on `connectionTimeout`; `503` timeouts cascade. | **Semaphore Backpressure (`429`)**<br>Bound concurrent DB access to `poolSize + small buffer` with a short `tryAcquire` timeout. | Shed excess load in <250 ms at the edge so accepted requests stay fast and predictable. |
| **External HTTP / LLM calls inside `@Transactional`** | Low throughput even under moderate traffic; connections idle in `active` state waiting on network sockets. | **Split Transaction Scope / Outbox**<br>Move external I/O outside the DB transaction, or persist an outbox event and process asynchronously. | Never hold a JDBC connection across network I/O; keep transactions strictly scoped to DB reads/writes. |
| **Read-heavy database saturation** | Pool saturated despite short queries and zero external I/O inside transactions. | **Cache-Aside (Redis) / Read Replicas**<br>Offload hot reads before they acquire a primary database connection. | Scale read capacity horizontally before increasing `maximumPoolSize` on your primary writer. |
