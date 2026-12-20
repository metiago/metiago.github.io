---
title: "Lab Notes: Why Basic Kafka Workflows Break Under Retries, Replays, and Duplicate Events"
date: 2026-12-20
tags: ["engineering", "java", "kafka", "spring-boot", "distributed-systems"]
author: Tiago
---

Wiring a Kafka producer to a consumer takes five minutes. Making that workflow survive network blips, database timeouts, duplicate deliveries, and topic replays is where things actually break.

While revisiting an older microservice experiment ([`spring-kafka-resilient-outbox`](https://github.com/metiago/spring-kafka-resilient-outbox): `shop-api` and `shop-validator`), I wanted to see all the ways a standard happy-path Kafka setup silently corrupts data when failures happen—and what it takes to harden it on **Java 25** and **Spring Boot 4**.

Instead of jumping straight to the final code, these notes walk through the exact failure modes I hit (both in the original prototype and while writing integration tests) and how each piece had to change.

## Architecture

To eliminate dual-writes between the database and the broker, `shop-api` writes both the `Shop` entity and an `OutboxEvent` inside a single PostgreSQL transaction. A background poller relays unpublished rows to `SHOP_TOPIC` using the order identifier as the partition key.

On the consumer side, `shop-validator` atomically claims the `eventId` in a `processed_events` table before decrementing inventory, then emits the outcome to `SHOP_TOPIC_EVENT`. Transient failures back off across retry topics before landing in a Dead-Letter Topic (DLT).

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant API as shop-api<br/>(Spring Boot 4 + Java 25)
    participant DB as PostgreSQL<br/>(shop_api / shop_validator)
    participant Kafka as Apache Kafka<br/>(KRaft Mode)
    participant Val as shop-validator<br/>(Idempotent Consumer)

    Client->>+API: POST /shop (Order payload)
    API->>+DB: BEGIN TX: Insert Shop (PENDING) + OutboxEvent
    DB-->>-API: COMMIT
    API-->>-Client: HTTP 200 OK (Order ID)

    loop Outbox Poller (SKIP LOCKED)
        API->>DB: Fetch unpublished events
        API->>Kafka: Publish to SHOP_TOPIC (Key: shopId)
        API->>DB: Mark OutboxEvent published
    end

    Kafka-->>+Val: Deliver event (with UUID eventId)
    Val->>DB: Atomic claim eventId in processed_events
    alt Already processed
        Val-->>Kafka: Acknowledge duplicate & skip
    else New event
        Val->>DB: Sorted atomic stock decrement (or rollback items)
        Val->>Kafka: Publish SUCCESS/ERROR to SHOP_TOPIC_EVENT
    end
    Kafka-->>+API: Deliver status update
    API->>DB: Update Shop status (if still PENDING)
```

*Figure 1: Order workflow combining Transactional Outbox, idempotent inventory reservation, and Kafka retries.*

## Infrastructure Setup

For local testing, I run PostgreSQL 17, Adminer, and Apache Kafka 3.9 in **KRaft mode** (no Zookeeper required) via `docker-compose.yml`:

```yaml
services:
  postgres:
    image: postgres:17-alpine
    environment:
      POSTGRES_USER: shop
      POSTGRES_PASSWORD: shop
      POSTGRES_DB: shop_api
    ports: ["5432:5432"]
    volumes:
      - postgres-data:/var/lib/postgresql/data
      - ./docker/postgres-init:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U shop"]
      interval: 5s
      timeout: 3s
      retries: 10

  adminer:
    image: adminer:latest
    ports: ["8082:8080"]
    environment:
      ADMINER_DEFAULT_SERVER: postgres
    depends_on:
      postgres:
        condition: service_healthy

  kafka:
    image: apache/kafka:3.9.0
    hostname: kafka
    ports: ["9092:9092"]
    environment:
      KAFKA_NODE_ID: 1
      KAFKA_PROCESS_ROLES: broker,controller
      KAFKA_LISTENERS: PLAINTEXT://:9092,CONTROLLER://:9093
      KAFKA_ADVERTISED_LISTENERS: PLAINTEXT://localhost:9092
      KAFKA_CONTROLLER_LISTENER_NAMES: CONTROLLER
      KAFKA_LISTENER_SECURITY_PROTOCOL_MAP: CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT
      KAFKA_CONTROLLER_QUORUM_VOTERS: 1@localhost:9093
      KAFKA_OFFSETS_TOPIC_REPLICATION_FACTOR: 1
      KAFKA_TRANSACTION_STATE_LOG_REPLICATION_FACTOR: 1
      KAFKA_TRANSACTION_STATE_LOG_MIN_ISR: 1
      KAFKA_GROUP_INITIAL_REBALANCE_DELAY_MS: 0
      KAFKA_NUM_PARTITIONS: 3

volumes:
  postgres-data:
```

Start the stack:

```bash
docker compose up -d
```

---

## Failure Mode 1: The Dual-Write Gap & Double Serialization (`shop-api`)

### What Was Broken
In the original `ShopController`, saving the order and publishing to Kafka happened in two separate calls:

```java
// ❌ BROKEN: Dual-write gap + double JSON encoding trap
shopRepository.save(shop);
String payload = objectMapper.writeValueAsString(saved);
kafkaTemplate.send("SHOP_TOPIC", saved.identifier(), payload); // JacksonJsonSerializer wraps String in extra quotes!
```

Two bugs lived here:
1. If Kafka timed out or the JVM crashed right after `shopRepository.save(shop)`, the order stayed stuck in `PENDING` forever.
2. Serializing `ShopDTO` to a `String` manually while `JacksonJsonSerializer` was configured on the producer caused **double-encoding** (`"{"eventId":...}"`), crashing the consumer with a `MismatchedInputException`.

### How It Was Fixed
Saving the `Shop` entity and the `OutboxEvent` now share a single `@Transactional` boundary. `OutboxPoller` reads pending rows using PostgreSQL `FOR UPDATE SKIP LOCKED` (so multiple replicas never claim the same batch), sends the raw JSON string via `StringSerializer`, and blocks on `.get()` until the broker confirms the write. If a publish fails mid-batch, it stops early without rethrowing so rows already acknowledged in that poll stay marked as published:

```java
// ✅ FIXED: Single transaction in ShopController
@PostMapping
@Transactional
public ShopDTO saveShop(@RequestBody ShopDTO request) {
    if (request.items() == null || request.items().isEmpty()) {
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "An order needs at least one item");
    }

    var pending = new ShopDTO(
            null,
            UUID.randomUUID().toString(),
            LocalDate.now(),
            ShopStatus.PENDING,
            request.buyerIdentifier(),
            request.items());

    var shop = Shop.convert(pending);
    shop.getItems().forEach(item -> item.setShop(shop));

    var event = ShopDTO.convert(shopRepository.save(shop), UUID.randomUUID().toString());
    var payload = objectMapper.writeValueAsString(event);

    outboxRepository.save(new OutboxEvent(event.eventId(), SHOP_TOPIC, event.identifier(), payload));
    return event;
}
```

```java
// ✅ FIXED: Multi-replica safe relay using StringSerializer
@Scheduled(fixedDelayString = "${outbox.poll-interval:1000}")
@Transactional
public void publishPending() {
    for (OutboxEvent event : repository.lockNextUnpublished(batchSize)) {
        try {
            kafka.send(event.getTopic(), event.getMessageKey(), event.getPayload())
                    .get();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            LOGGER.warn("Outbox relay interrupted before event {} was acknowledged", event.getEventId());
            return;
        } catch (Exception e) {
            // Stop the batch but keep the rows already acknowledged as published: rethrowing here would roll
            // back their flags and re-send them on the next poll. This row stays unpublished and is retried.
            LOGGER.error("Outbox publish failed for event {}; retrying on next poll", event.getEventId(), e);
            return;
        }
        event.markPublished();
    }
}
```

---

## Failure Mode 2: Swallowed Exceptions & Replay Regressions (`shop-api`)

### What Was Broken
When `shop-validator` emitted status updates back to `SHOP_TOPIC_EVENT`, the original listener swallowed errors and overwrote status blindly:

```java
// ❌ BROKEN: Swallowed exceptions drop updates; replays overwrite terminal states
@KafkaListener(topics = "SHOP_TOPIC_EVENT", groupId = "shop-api")
public void listenShopEvents(ShopDTO event) {
    try {
        Shop shop = shopRepository.findByIdentifier(event.identifier());
        shop.setStatus(event.status()); // Overwrites DELIVERED/CANCELLED on replay!
        shopRepository.save(shop);
    } catch (Exception e) {
        LOGGER.error("Failed to update shop", e); // Spring Kafka commits offset anyway!
    }
}
```

If PostgreSQL had a brief timeout, Spring Kafka still committed the offset and lost the status update permanently. Worse, replaying an older partition event could regress an order that had already moved to a later state.

### How It Was Fixed
Removing the `try/catch`, annotating with `@RetryableTopic` + `@Transactional`, and guarding state transitions so only `PENDING` orders can move to a terminal state (`SUCCESS` or `ERROR`):

```java
// ✅ FIXED: Bounded retries + terminal state guard
@RetryableTopic(
        attempts = "${shop.retry.attempts:4}",
        backOff =
                @BackOff(
                        delayString = "${shop.retry.delay:1000}",
                        multiplier = 2.0,
                        maxDelayString = "${shop.retry.max-delay:10000}"))
@KafkaListener(topics = SHOP_TOPIC_EVENT_NAME, groupId = "shop-api")
@Transactional
public void listenShopEvents(ShopDTO event) {
    Shop shop = shopRepository.findByIdentifier(event.identifier());
    if (shop == null) {
        throw new IllegalStateException("Unknown shop " + event.identifier());
    }
    if (!ShopStatus.isTerminal(event.status())) {
        LOGGER.warn(
                "Ignoring non-terminal status [{}] for shop [{}] (event {})",
                event.status(),
                event.identifier(),
                event.eventId());
        return;
    }
    if (!ShopStatus.PENDING.equals(shop.getStatus())) {
        LOGGER.info(
                "Shop [{}] already {}; ignoring replayed status [{}] (event {})",
                event.identifier(),
                shop.getStatus(),
                event.status(),
                event.eventId());
        return;
    }
    shop.setStatus(event.status());
    shopRepository.save(shop);
}
```

---

## Failure Mode 3: Replay-Unsafe & Partial Inventory Leaks (`shop-validator`)

### What Was Broken
The original validator had three subtle data-corruption bugs when handling multi-item orders, duplicates, and replays:

```java
// ❌ BROKEN: No deduplication, partial stock leaks on item #2 failure, async send
@KafkaListener(topics = "SHOP_TOPIC", groupId = "shop-validator")
@Transactional
public void listenShopTopic(ShopDTO shop) {
    boolean valid = shop.items().stream().allMatch(item ->
        products.decrementIfAvailable(item.productIdentifier(), item.amount()) == 1
    );
    // If item #1 succeeded and item #2 failed, item #1's stock was still deducted!
    String status = valid ? "SUCCESS" : "ERROR";
    kafka.send(EVENT_TOPIC, shop.identifier(), shop.withStatus(status)); // Async: DB can commit even if Kafka fails
}
```

1. **Duplicate Approvals:** Replaying `SHOP_TOPIC` deducted stock a second time.
2. **Partial Stock Leaks:** In a 2-item order where item #1 had stock and item #2 did not, `allMatch` stopped at item #2 and returned `ERROR` without rolling back item #1's decrement.
3. **Replay Approval After Restock:** If a rejected order wasn't recorded in `processed_events`, replaying the topic after a restock would approve an order that had already failed.
4. **Silent Lost Replies:** Calling `kafka.send(...)` without `.get()` allowed PostgreSQL to commit `ProcessedEvent` before Kafka confirmed receipt of the reply.

### How It Was Fixed
We claim the `eventId` atomically (`INSERT ... ON CONFLICT DO NOTHING`), sort items by `productIdentifier` to prevent row-lock deadlocks, explicitly restore previously reserved items when a later item fails, and block on `kafka.send(...).get()` before committing:

```java
// ✅ FIXED: Atomic claim, deadlock-safe ordering, compensation on partial failure, sync broker ACK
@RetryableTopic(
        attempts = "${shop.retry.attempts:4}",
        backOff =
                @BackOff(
                        delayString = "${shop.retry.delay:1000}",
                        multiplier = 2.0,
                        maxDelayString = "${shop.retry.max-delay:10000}"))
@KafkaListener(topics = SHOP_TOPIC, groupId = "shop-validator")
@Transactional
public void listenShopTopic(ShopDTO shop) {
    if (shop.eventId() == null || processed.existsById(shop.eventId()) || processed.claim(shop.eventId()) == 0) {
        LOGGER.info("Skipping duplicate or missing eventId: {}", shop.eventId());
        return;
    }

    boolean allReserved = reserveAllItems(shop);
    String status = allReserved ? SUCCESS : ERROR;

    var result = new ShopDTO(
            shop.eventId(),
            shop.identifier(),
            shop.dateShop(),
            status,
            shop.buyerIdentifier(),
            shop.items());

    try {
        kafka.send(EVENT_TOPIC, shop.identifier(), result).get();
    } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        throw new IllegalStateException("Interrupted while publishing result of event " + shop.eventId(), e);
    } catch (ExecutionException e) {
        throw new IllegalStateException(
                "Broker did not acknowledge result of event " + shop.eventId(), e.getCause());
    }
}

private boolean reserveAllItems(ShopDTO shop) {
    if (shop.items() == null || shop.items().isEmpty()) {
        return false;
    }

    var sortedItems = shop.items().stream()
            .sorted(Comparator.comparing(ShopItemDTO::productIdentifier))
            .toList();

    var reserved = new ArrayList<ShopItemDTO>();
    for (var item : sortedItems) {
        if (item.amount() == null || item.amount() <= 0
                || products.decrementIfAvailable(item.productIdentifier(), item.amount()) != 1) {
            reserved.forEach(r -> products.incrementStock(r.productIdentifier(), r.amount()));
            return false;
        }
        reserved.add(item);
    }
    return true;
}
```

---

## Failure Mode 4: Infinite DLT Loops & Regex Traps in Spring Kafka

Even after fixing the business logic, integration tests with embedded Kafka and Testcontainers surfaced three framework traps:

1. **Poison-Pill Loops:** Without `ErrorHandlingDeserializer`, malformed JSON crashes the listener container before reaching application code and loops forever. Wrapping `JacksonJsonDeserializer` inside `ErrorHandlingDeserializer` lets Spring Kafka catch deserialization failures and route them directly to the DLT instead of blocking the partition.
2. **Non-Deterministic Regex Routing:** `DelegatingByTopicSerializer` stores patterns in an unordered map. Configuring both `.*-dlt` and `.*` causes `SHOP_TOPIC-dlt` to match both—meaning Spring Kafka can randomly pick the wrong serializer across restarts. The catch-all belongs in `spring.kafka.value.serialization.bytopic.default`, not a `.*` regex.
3. **Different Producer Defaults Across Services:** `shop-api` relays pre-serialized JSON `String` payloads from the outbox table, so its producer defaults to `StringSerializer`—yet `@RetryableTopic` republishes failed `ShopDTO` records to `*-retry-*` and `*-dlt` topics, which would throw a `ClassCastException` without topic-based routing to `JacksonJsonSerializer`. Meanwhile, `shop-validator` only produces `ShopDTO` objects and can use `JacksonJsonSerializer` directly.

### How It Was Fixed
Both services rely on Spring Boot's auto-configured `KafkaTemplate`—no custom `KafkaConfig` bean required—and share the same `ErrorHandlingDeserializer` consumer setup.

In `shop-api`, `DelegatingByTopicSerializer` keeps `StringSerializer` as the default for raw outbox JSON while routing `.*-retry-.*` and `.*-dlt` to `JacksonJsonSerializer`:

```yaml
# shop-api/src/main/resources/application.yml
spring:
  kafka:
    bootstrap-servers: ${KAFKA_BOOTSTRAP_SERVERS:localhost:9092}
    producer:
      key-serializer: org.apache.kafka.common.serialization.StringSerializer
      value-serializer: org.springframework.kafka.support.serializer.DelegatingByTopicSerializer
      properties:
        spring.kafka.value.serialization.bytopic.config: .*-retry-.*:org.springframework.kafka.support.serializer.JacksonJsonSerializer, .*-dlt:org.springframework.kafka.support.serializer.JacksonJsonSerializer
        spring.kafka.value.serialization.bytopic.default: org.apache.kafka.common.serialization.StringSerializer
    consumer:
      group-id: shop-api
      auto-offset-reset: earliest
      key-deserializer: org.apache.kafka.common.serialization.StringDeserializer
      value-deserializer: org.springframework.kafka.support.serializer.ErrorHandlingDeserializer
      properties:
        spring.deserializer.value.delegate.class: org.springframework.kafka.support.serializer.JacksonJsonDeserializer
        spring.json.value.default.type: com.example.main.dto.ShopDTO
        spring.json.use.type.headers: false

outbox:
  poll-interval: 1000
  batch-size: 100
```

In `shop-validator`, every outbound topic carries `ShopDTO`, so the producer uses `JacksonJsonSerializer` directly (with `acks: all` and idempotence enabled) and the consumer mirrors `shop-api`'s `ErrorHandlingDeserializer` configuration:

```yaml
# shop-validator/src/main/resources/application.yml
spring:
  kafka:
    bootstrap-servers: ${KAFKA_BOOTSTRAP_SERVERS:localhost:9092}
    producer:
      acks: all
      key-serializer: org.apache.kafka.common.serialization.StringSerializer
      value-serializer: org.springframework.kafka.support.serializer.JacksonJsonSerializer
      properties:
        enable.idempotence: true
        spring.json.add.type.headers: false
    consumer:
      group-id: shop-validator
      auto-offset-reset: earliest
      key-deserializer: org.apache.kafka.common.serialization.StringDeserializer
      value-deserializer: org.springframework.kafka.support.serializer.ErrorHandlingDeserializer
      properties:
        spring.deserializer.value.delegate.class: org.springframework.kafka.support.serializer.JacksonJsonDeserializer
        spring.json.value.default.type: com.example.main.dto.ShopDTO
        spring.json.trusted.packages: com.example.main.dto
        spring.json.use.type.headers: false
```

Both listeners share the same `@DltHandler` signature:

```java
@DltHandler
public void handleDlt(
        @Payload(required = false) ShopDTO payload,
        @Header(KafkaHeaders.RECEIVED_TOPIC) String topic,
        @Header(value = KafkaHeaders.EXCEPTION_MESSAGE, required = false) String exceptionMessage) {

    LOGGER.error("Message routed to DLT [{}]. Payload: {}. Reason: {}", topic, payload, exceptionMessage);
}
```

With this setup, valid `ShopDTO` records that exhaust business retries arrive at `@DltHandler` as typed objects, while malformed JSON poison pills are routed to `*-dlt` and intercepted by Spring Kafka's `ErrorHandlingDeserializer` (`checkDeser()`)—logging the deserialization failure and dropping the record without looping or crashing the DLT listener. (If you need raw malformed bytes delivered verbatim into `@DltHandler`, pair a `DelegatingByTypeSerializer` on the producer with `ByteArrayDeserializer` on `.*-dlt` and accept `byte[]` in the handler.)

## Testing End-to-End

Clone [the repository](https://github.com/metiago/spring-kafka-resilient-outbox), start PostgreSQL, Kafka, `shop-api`, and `shop-validator` (or run `mvn test` to execute the Testcontainers + embedded Kafka suite), and submit a new order using one of the product identifiers seeded by `shop-validator/src/main/resources/data.sql` (`123456789` or `987654321`):

```bash
curl -X POST http://localhost:8080/shop \
  -H "Content-Type: application/json" \
  -d '{
    "buyerIdentifier": "buyer-123",
    "items": [
      {
        "productIdentifier": "123456789",
        "amount": 2,
        "price": 49.90
      }
    ]
  }'
```

Query `GET http://localhost:8080/shop` to confirm the order transitions from `PENDING` to `SUCCESS` (or `ERROR` when stock runs out).

## Trade-offs & When Simpler Tools Win

Building this out is a great exercise in distributed systems mechanics, but it is worth being honest about what it solves—and when it is overkill:

* **Application & UX edge cases still exist:** Because inventory validation is asynchronous, a user can receive an initial `200 OK (PENDING)` and see the order flip to `ERROR` seconds later if stock runs out. Likewise, `processed_events` deduplicates internal Kafka deliveries, not double-clicks at the HTTP edge (which require an `Idempotency-Key` header), and messages landing in a DLT still need an operational workflow so orders don't sit in `PENDING` indefinitely.
* **You don't need Kafka just to get replays:** Once you maintain an append-only `outbox` table in PostgreSQL, you can replay events on **RabbitMQ** just as easily by resetting `published = false`. For many transactional workloads in finance or healthcare—where throughput isn't in the millions of events per minute—RabbitMQ (with Quorum Queues and native DLX/TTL retries) avoids partition head-of-line blocking, rebalance overhead, and extra retry-topic proliferation. Kafka pays off when you actually need high-throughput streaming or multiple independent consumers replaying the same log at their own pace.

Ultimately, the core reliability primitives here—an append-only Transactional Outbox, atomic idempotent consumers, and compensating rollbacks—are broker-agnostic. In a follow-up note, we will explore extending these same patterns to payment engines with edge `Idempotency-Key` headers and double-entry ledgers.
