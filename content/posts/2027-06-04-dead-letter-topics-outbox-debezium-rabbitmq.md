---
title: "Surviving Dead-Letter Topics and Scaling Outbox: Operational Redrives, Debezium CDC, and When RabbitMQ Wins"
date: 2026-12-22
tags: ["engineering", "java", "kafka", "rabbitmq", "debezium", "spring-boot", "distributed-systems"]
author: Tiago
---

Across the first two parts of this series, we systematically closed the data-corruption holes in an event-driven commerce workflow:

- In [Part 1](https://github.com/metiago/spring-kafka-resilient-outbox/tree/part-1) (*Why Basic Kafka Workflows Break Under Retries, Replays, and Duplicate Events*), we hardened the internal Kafka boundary between `shop-api` and `shop-validator` with a Transactional Outbox (`FOR UPDATE SKIP LOCKED`), atomic `processed_events` deduplication (`INSERT ... ON CONFLICT DO NOTHING`), and `@RetryableTopic` + Dead-Letter Topics.
- In [Part 2](https://github.com/metiago/spring-kafka-resilient-outbox/tree/part-2) (*Hardening the Edge and Money Movement: Idempotency Keys, Double-Entry Ledgers, and Compensating Sagas*), we protected the HTTP edge with `Idempotency-Key` deduplication, added `shop-payment` with a Double-Entry Ledger and sorted row-level locking, and wired a compensating Saga so payment failures restore reserved inventory instead of leaking stock.

Those primitives stop silent corruption, double charges, and leaked stock—but production systems don't stop failing just because your invariants are sound:

1. **Messages still hit Dead-Letter Topics.** A bad deployment, a downstream outage that outlasts your retry backoff, or a transient schema mismatch will push valid business events into a DLT. If your `@DltHandler` only writes a log line, those orders rot in `PENDING` forever.
2. **Polling `outbox_events` every second has a cost.** `FOR UPDATE SKIP LOCKED` is dead simple to operate, but it adds up to 1 second of relay latency and keeps hitting PostgreSQL with polling queries and `UPDATE` write amplification even when traffic is idle.
3. **Kafka is not always the right broker.** Many transactional services don't need multi-consumer log replay or massive partitioned throughput—they just need durable work-queue delivery with delayed retries and a DLQ.

In this final post of the trilogy, we complete the codebase—[`spring-kafka-resilient-outbox`](https://github.com/metiago/spring-kafka-resilient-outbox/tree/part-3) (tag `part-3`), running on **Java 25**, **Spring Boot 4.2**, **PostgreSQL 17**, **Apache Kafka 3.9**, **Debezium Server 3.0**, and **RabbitMQ 4**—by addressing three operational and architectural failure modes:

- **`PENDING` limbo and black-hole Dead-Letter Topics** in `shop-api` (port `8080`) and `shop-validator` (port `8081`)
- **Outbox polling latency and database overhead** via optional **Debezium Server CDC** WAL streaming
- **Over-engineering with Kafka when a queue fits better** via a standalone **`shop-rabbitmq`** module (port `8084`)

---

## Architecture

### 1. Operational DLT Recovery Loop & Optional Debezium CDC Path

`shop-api` now supports two mutually exclusive outbox relay modes controlled by `outbox.poller.enabled`: the default `OutboxPoller` (`FOR UPDATE SKIP LOCKED`) or **Debezium Server 3.0** streaming `public.outbox_events` directly from PostgreSQL 17's logical WAL (`wal_level=logical`) via the Outbox Event Router SMT. Downstream, any event that exhausts `@RetryableTopic` lands in `dead_letter_events` as `UNRESOLVED`, giving operators an auditable `/admin/dlt` workflow to inspect, discard, or safely redrive raw JSON back to `original_topic`.

```mermaid
flowchart LR
    Client["Client (POST /shop)"] --> API["shop-api (8080)"]
    API -->|"TX: shop + outbox_events"| PG[("PostgreSQL 17\nwal_level=logical")]

    subgraph OutboxRelay["Outbox Relay (Choose One)"]
        Poller["OutboxPoller\noutbox.poller.enabled=true\nSKIP LOCKED every 1s"]
        Debezium["Debezium Server 3.0\noutbox.poller.enabled=false\npgoutput WAL + EventRouter SMT"]
    end

    PG -.->|"Default: SQL Poll"| Poller
    PG -.->|"Profile cdc: WAL Stream"| Debezium
    Poller --> Kafka["Apache Kafka 3.9\n(SHOP_TOPIC / SHOP_TOPIC_EVENT)"]
    Debezium --> Kafka

    Kafka --> Consumer["Idempotent Consumers\n(shop-validator / shop-api)\nprocessed_events + terminal guards"]
    Consumer -->|"Exhausted @RetryableTopic"| DltHandler["@DltHandler"]
    DltHandler -->|"INSERT UNRESOLVED"| DltTable[("dead_letter_events")]

    Operator["Operator / Runbook"] -->|"GET /admin/dlt"| AdminAPI["DeadLetterAdminController"]
    AdminAPI --> DltTable
    Operator -->|"POST /admin/dlt/{id}/discard\n(shop-api: PENDING -> ERROR)"| AdminAPI
    Operator -->|"POST /admin/dlt/{id}/redrive\n(FOR UPDATE + StringSerializer)"| AdminAPI
    AdminAPI -->|"Sync .get() to original_topic\n(UNRESOLVED -> RETRIED)"| Kafka
```

### 2. RabbitMQ Quorum Queue + Native DLX/TTL Retry Topology (`shop-rabbitmq`)

Instead of spinning up Kafka topics for every retry tier (`*-retry-0`, `*-retry-1`, `*-dlt`), `shop-rabbitmq` uses Raft-replicated **Quorum Queues** (`x-queue-type: quorum`), correlated publisher confirms from its own Transactional Outbox, and native Dead-Letter Exchange (DLX) + per-queue TTL routing bounded by RabbitMQ's `x-death` counter:

```mermaid
flowchart LR
    Outbox["RabbitOutboxPoller\n(SKIP LOCKED + Publisher Confirms)"] -->|"routing: shop.created"| ShopEx["shop.exchange\n(Direct)"]
    ShopEx --> ShopQ["shop.queue\n(Quorum Queue)"]
    ShopQ --> Listener["ShopOrderListener\n+ ShopOrderProcessor\n(processed_events)"]

    Listener -->|"Failure & x-death < maxRetries\n(AmqpRejectAndDontRequeueException)"| RetryEx["shop.retry.exchange\n(Direct)"]
    RetryEx -->|"routing: shop.retry"| RetryQ["shop.retry.1s\n(Quorum Queue, TTL 1000ms)"]
    RetryQ -->|"TTL expires -> DLX\n(routing: shop.created)"| ShopEx

    Listener -->|"x-death >= maxRetries\n(Publisher Confirms + headers)"| Dlx["shop.dlx\n(Direct)"]
    Dlx -->|"routing: shop.dlq"| Dlq["shop.dlq\n(Quorum Queue)"]
```

---

## Failure Mode 1: The `PENDING` Limbo & Black-Hole Dead-Letter Topics (`shop-api` & `shop-validator`)

### What Was Broken

In Parts 1 and 2, `@RetryableTopic` protected consumer partitions from poison pills and transient errors, but `@DltHandler` did nothing except call `LOGGER.error(...)`.

In production, a log-only DLT creates three operational failures:

1. **Orders trapped in `PENDING` limbo.** Suppose `shop-validator` fails to reserve stock because of a transient bug or DB constraint issue, or `shop-api` receives a terminal `SHOP_TOPIC_EVENT` during a bad deploy. After four attempts, the record lands on `*-dlt`, the listener logs a warning, and the customer's order stays `PENDING` forever.
2. **No safe operator workflow.** Once engineers fix the underlying bug, how do they inspect what failed, separate genuinely unrecoverable poison records from fixable orders, or redrive a single message without running ad-hoc `kafka-console-producer` scripts against production? And what stops two on-call engineers from redriving the same message concurrently?
3. **The double-encoding trap on redrive.** Remember the serializer bug from Part 1: `shop-validator` defaults to `JacksonJsonSerializer` for outbound `ShopDTO` records, while `dead_letter_events.payload` stores the raw JSON string. If you pass a raw JSON `String` straight into `KafkaTemplate` backed by `JacksonJsonSerializer`, Kafka writes `"{\"eventId\":\"...\"}"` (a JSON string containing escaped JSON) instead of a JSON object—breaking deserialization on the very consumer you're trying to recover.

### How It Was Fixed

First, both `shop-api` and `shop-validator` persist every dead-lettered record in a dedicated `dead_letter_events` table (`schema.sql`):

```sql
create table if not exists dead_letter_events (
    id uuid primary key,
    original_topic varchar(128) not null,
    dlt_topic varchar(128) not null,
    message_key varchar(128),
    payload text not null,
    exception_message text,
    status varchar(20) not null,
    created_at timestamptz not null default now(),
    resolved_at timestamptz
);
create index if not exists idx_dead_letter_events_status on dead_letter_events (status, created_at);
```

Second, `@DltHandler` in `shop-api` (`ReceiveKafkaMessage`) and `shop-validator` (`ReceiveKafkaMessage` and `PaymentFailedListener`) no longer stops at logging—it extracts the Kafka headers (`RECEIVED_TOPIC`, `ORIGINAL_TOPIC`, `RECEIVED_KEY`, `EXCEPTION_MESSAGE`) and records an `UNRESOLVED` row via `DeadLetterService`:

```java
@DltHandler
public void handleDlt(
        @Payload(required = false) ShopDTO payload,
        @Header(KafkaHeaders.RECEIVED_TOPIC) String topic,
        @Header(value = KafkaHeaders.ORIGINAL_TOPIC, required = false) String originalTopic,
        @Header(value = KafkaHeaders.RECEIVED_KEY, required = false) String messageKey,
        @Header(value = KafkaHeaders.EXCEPTION_MESSAGE, required = false) String exceptionMessage) {

    LOGGER.error("Message routed to DLT [{}]. Payload: {}. Reason: {}", topic, payload, exceptionMessage);
    deadLetterService.record(originalTopic, topic, messageKey, payload, exceptionMessage);
}
```

When recording, `DeadLetterService.resolveOriginalTopic` strips any `-retry-\d+` or `-dlt` suffix (`candidate.replaceFirst("(-retry-\\d+|-dlt)$", "")`) so `original_topic` always points cleanly back to the root business topic (`SHOP_TOPIC`, `SHOP_PAYMENT_FAILED_TOPIC`, or `SHOP_TOPIC_EVENT`).

Third, both services expose a minimal administrative API in `DeadLetterAdminController`:

```java
@RestController
@RequestMapping("/admin/dlt")
public class DeadLetterAdminController {

    private final DeadLetterService deadLetterService;

    public DeadLetterAdminController(DeadLetterService deadLetterService) {
        this.deadLetterService = deadLetterService;
    }

    @GetMapping
    public List<DeadLetterEventDTO> listUnresolved() {
        return deadLetterService.listUnresolved();
    }

    @PostMapping("/{id}/redrive")
    public DeadLetterEventDTO redrive(@PathVariable UUID id) {
        return deadLetterService.redrive(id);
    }

    @PostMapping("/{id}/discard")
    public DeadLetterEventDTO discard(@PathVariable UUID id) {
        return deadLetterService.discard(id);
    }
}
```

Inside `DeadLetterService`, both `redrive` and `discard` acquire a row-level pessimistic write lock (`@Lock(LockModeType.PESSIMISTIC_WRITE)` -> `SELECT ... FOR UPDATE` via `DeadLetterEventRepository.findByIdForUpdate`) before checking state. If another operator or a duplicate click already moved the row out of `UNRESOLVED`, the call fails cleanly with **`409 Conflict`**:

```java
@Transactional
public DeadLetterEventDTO redrive(UUID id) {
    DeadLetterEvent event = repository
            .findByIdForUpdate(id)
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "DLT event not found: " + id));

    if (!DeadLetterStatus.UNRESOLVED.equals(event.getStatus())) {
        throw new ResponseStatusException(
                HttpStatus.CONFLICT, "DLT event " + id + " is already " + event.getStatus());
    }

    try {
        kafka.send(event.getOriginalTopic(), event.getMessageKey(), event.getPayload())
                .get();
    } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        throw new ResponseStatusException(
                HttpStatus.SERVICE_UNAVAILABLE, "Interrupted while redriving DLT event " + id, e);
    } catch (ExecutionException e) {
        throw new ResponseStatusException(
                HttpStatus.BAD_GATEWAY, "Broker rejected redrive for DLT event " + id, e.getCause());
    }

    event.markRetried(Instant.now());
    return DeadLetterEventDTO.from(repository.save(event));
}

@Transactional
public DeadLetterEventDTO discard(UUID id) {
    DeadLetterEvent event = repository
            .findByIdForUpdate(id)
            .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "DLT event not found: " + id));

    if (!DeadLetterStatus.UNRESOLVED.equals(event.getStatus())) {
        throw new ResponseStatusException(
                HttpStatus.CONFLICT, "DLT event " + id + " is already " + event.getStatus());
    }

    String orderIdentifier = extractOrderIdentifier(event);
    if (orderIdentifier != null) {
        Shop shop = shopRepository.findByIdentifier(orderIdentifier);
        if (shop != null && ShopStatus.PENDING.equals(shop.getStatus())) {
            shop.setStatus(ShopStatus.ERROR);
            shopRepository.save(shop);
        }
    }

    event.markDiscarded(Instant.now());
    return DeadLetterEventDTO.from(repository.save(event));
}
```

Notice two crucial details:

1. **No double-encoding on redrive.** In `shop-api/src/main/resources/application.yml`, `DelegatingByTopicSerializer` already defaults to `StringSerializer` (using `JacksonJsonSerializer` only for `.*-retry-.*` and `.*-dlt`). In `shop-validator/src/main/resources/application.yml`, outbound `ShopDTO` topics default to `JacksonJsonSerializer`, so we explicitly route redrive target topics to `StringSerializer`:

```yaml
spring:
  kafka:
    producer:
      acks: all
      key-serializer: org.apache.kafka.common.serialization.StringSerializer
      value-serializer: org.springframework.kafka.support.serializer.DelegatingByTopicSerializer
      properties:
        enable.idempotence: true
        spring.json.add.type.headers: false
        spring.kafka.value.serialization.bytopic.config: SHOP_TOPIC:org.apache.kafka.common.serialization.StringSerializer, SHOP_PAYMENT_FAILED_TOPIC:org.apache.kafka.common.serialization.StringSerializer
        spring.kafka.value.serialization.bytopic.default: org.springframework.kafka.support.serializer.JacksonJsonSerializer
```

2. **End-to-end replay safety.** Redriving sends the exact original JSON payload—including its original `eventId` and `message_key`—back to `original_topic` and waits synchronously for broker acknowledgment (`.get()`) before transitioning the DLT row to `RETRIED`. Downstream, `shop-validator`'s `processed_events` (`INSERT ... ON CONFLICT DO NOTHING`) and `shop-api`'s terminal-status guard (`PENDING -> SUCCESS/ERROR` only) guarantee that even if a redriven message races with an in-flight retry, inventory is never double-decremented and terminal orders are never overwritten. And when an event is unrecoverable, `POST /admin/dlt/{id}/discard` in `shop-api` closes the `PENDING` limbo by atomically moving the stuck order to `ERROR`.

---

## Failure Mode 2: Outbox Polling Overhead & Latency (`shop-api` + Debezium CDC)

### What Was Broken

Our Part 1 `OutboxPoller` runs `@Scheduled(fixedDelayString = "${outbox.poll-interval:1000}")` with:

```sql
select * from outbox_events
where published = false
order by id
limit :limit
for update skip locked
```

That design is rock-solid for low-to-moderate throughput, but it has structural trade-offs as traffic scales:

1. **Up to 1 second of relay latency.** An order written 10 ms after a poll tick sits idle in PostgreSQL for 990 ms before `OutboxPoller` wakes up (averaging ~500 ms added to end-to-end order latency).
2. **Constant idle queries and write amplification.** Every `shop-api` replica polls PostgreSQL every second even at 3 AM with zero orders. Under load, every relayed event incurs *two* database writes: the initial `INSERT` into `outbox_events` plus `UPDATE outbox_events SET published = true`, creating extra WAL volume and autovacuum pressure on the table.

### How It Was Fixed

Instead of deleting `OutboxPoller`, we make the relay strategy switchable via configuration. `OutboxPoller` is now guarded by `@ConditionalOnProperty`:

```java
@Component
@ConditionalOnProperty(name = "outbox.poller.enabled", havingValue = "true", matchIfMissing = true)
public class OutboxPoller {
    // ...
}
```

When running in CDC mode, `shop-api/src/main/resources/application-cdc.yml` turns the polling bean off completely:

```yaml
outbox:
  poller:
    enabled: false
```

On the infrastructure side, `docker-compose.yml` starts PostgreSQL 17 with logical replication enabled (`wal_level=logical`) and adds an optional **Debezium Server 3.0** container under the `cdc` profile:

```yaml
  postgres:
    image: postgres:17-alpine
    command: ["postgres", "-c", "wal_level=logical"]
    # ...

  debezium:
    image: quay.io/debezium/server:3.0
    profiles: ["cdc"]
    depends_on:
      postgres:
        condition: service_healthy
      kafka:
        condition: service_started
    volumes:
      - ./docker/debezium/application.properties:/debezium/conf/application.properties:ro
      - debezium-data:/debezium/data
```

Debezium reads committed `INSERT`s directly from PostgreSQL's Write-Ahead Log using the native `pgoutput` logical decoding plugin and transforms each `public.outbox_events` row with the **Outbox Event Router SMT** (`docker/debezium/application.properties`):

```properties
# --- Kafka Sink ---
debezium.sink.type=kafka
debezium.sink.kafka.producer.bootstrap.servers=kafka:29092
debezium.sink.kafka.producer.key.serializer=org.apache.kafka.common.serialization.StringSerializer
debezium.sink.kafka.producer.value.serializer=org.apache.kafka.common.serialization.StringSerializer
debezium.sink.kafka.producer.acks=all
debezium.sink.kafka.producer.enable.idempotence=true

# --- Serialization (schemaless JSON, matching OutboxPoller wire format) ---
debezium.format.key=json
debezium.format.key.schemas.enable=false
debezium.format.value=json
debezium.format.value.schemas.enable=false

# --- PostgreSQL Source Connector ---
debezium.source.connector.class=io.debezium.connector.postgresql.PostgresConnector
debezium.source.offset.storage.file.filename=/debezium/data/offsets.dat
debezium.source.offset.flush.interval.ms=1000
debezium.source.database.hostname=postgres
debezium.source.database.port=5432
debezium.source.database.user=shop
debezium.source.database.password=shop
debezium.source.database.dbname=shop_api
debezium.source.topic.prefix=shop
debezium.source.plugin.name=pgoutput
debezium.source.slot.name=shop_outbox_slot
debezium.source.publication.name=shop_outbox_pub
debezium.source.publication.autocreate.mode=filtered
debezium.source.table.include.list=public.outbox_events
debezium.source.tombstones.on.delete=false

# --- Outbox Event Router SMT ---
debezium.transforms=outbox
debezium.transforms.outbox.type=io.debezium.transforms.outbox.EventRouter
debezium.transforms.outbox.table.field.event.id=event_id
debezium.transforms.outbox.table.field.event.key=message_key
debezium.transforms.outbox.table.field.event.type=topic
debezium.transforms.outbox.table.field.event.payload=payload
debezium.transforms.outbox.table.field.event.timestamp=created_at
debezium.transforms.outbox.route.by.field=topic
debezium.transforms.outbox.route.topic.replacement=${routedByValue}
debezium.transforms.outbox.table.expand.json.payload=true
```

Two properties do the heavy lifting to keep this a drop-in replacement:

- `debezium.transforms.outbox.route.topic.replacement=${routedByValue}` routes each row straight to the value in the `topic` column (`SHOP_TOPIC`) instead of a Debezium-prefixed `outbox.event.*` topic.
- `debezium.transforms.outbox.table.expand.json.payload=true` combined with `schemas.enable=false` unwraps our `payload` text column into a clean schemaless JSON object—producing the **exact same Kafka wire format** as `OutboxPoller`. Neither `shop-validator` nor `shop-payment` needs a single code change.

### Operational Caveat: The PostgreSQL Replication Slot Disk-Exhaustion Trap

Log-based CDC cuts relay latency from ~1 second to single-digit milliseconds and removes polling queries, **but it is not a free upgrade**.

PostgreSQL logical replication slots (`shop_outbox_slot`) guarantee that the database will not recycle any WAL segment until the slot consumer has confirmed reading past it. If Debezium crashes, loses Kafka connectivity, or gets left running in a forgotten staging environment while traffic keeps hitting PostgreSQL:

- **Unconsumed WAL accumulates on `pg_wal` until the database disk hits 100% and PostgreSQL crashes**—taking down your primary OLTP workload, not just the event relay.
- To guard against this in production, you must alert aggressively on `pg_replication_slots` lag (`pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)`) and set PostgreSQL's `max_slot_wal_keep_size` as a circuit breaker—understanding that once the limit trips, PostgreSQL invalidates the slot and you must rebuild/resync the connector.
- Also note that with `OutboxPoller` turned off, nobody updates `published = true` anymore, so you still need a table cleanup strategy (periodic partitioned `DROP`s, or deleting the outbox row inside the same transaction right after inserting it—PostgreSQL still writes the `INSERT` to WAL, and `tombstones.on.delete=false` tells Debezium to ignore the delete).

If your service handles tens or hundreds of orders per second and can tolerate 200–1000 ms of async relay latency, **`FOR UPDATE SKIP LOCKED` polling is dramatically simpler to operate**—zero extra infrastructure, zero replication slot failure modes. Reach for Debezium CDC when you genuinely need sub-50 ms relay latency, very high write throughput, or zero polling load on a heavily contended primary database.

---

## Failure Mode 3: Over-Engineering with Kafka When a Queue Fits Better (`shop-rabbitmq`)

### What Was Broken

Over Parts 1–3, look at how much Kafka-specific machinery we had to configure just to get reliable asynchronous order processing:

- Running Kafka in KRaft mode (controllers, quorum voters, partition planning, consumer-group rebalancing).
- Managing topic proliferation from `@RetryableTopic`: every business topic spawns `*-retry-0`, `*-retry-1`, `*-retry-2`, and `*-dlt` topics.
- Writing custom `DelegatingByTopicSerializer` regex rules and `ErrorHandlingDeserializer` wrappers just to keep raw JSON outbox payloads, `ShopDTO` retries, and poison pills from colliding.

Kafka earns that complexity when you need **independent multi-consumer fan-out from a durable commit log**, **historical offset replay**, **stream processing**, or **hundreds of thousands of messages per second**.

But if your workload is simply *"enqueue a transactional job, retry it a few times with backoff if a dependency blips, dead-letter it if it stays broken, and process each message once,"* a broker built for work queues—**RabbitMQ**—solves the same reliability problem with a fraction of the moving parts.

### How It Was Fixed

We added a standalone **`shop-rabbitmq`** module (port `8084`, database `shop_rabbitmq`) built on **Spring Boot 4.2** (`spring-boot-starter-rabbitmq`) and **RabbitMQ 4** (`rabbitmq:4-management-alpine` under the `rabbitmq` Docker Compose profile). It implements the exact same three reliability guarantees we built for Kafka.

#### 1. Quorum Queues + Transactional Outbox with Correlated Publisher Confirms

In RabbitMQ 4, legacy Classic Mirrored Queues are gone; **Quorum Queues** (`x-queue-type: quorum`) use Raft consensus for replicated durability and poison-message safety.

In `shop-rabbitmq/src/main/resources/application.yml`, we enable correlated publisher confirms and disable infinite requeue loops:

```yaml
spring:
  rabbitmq:
    host: ${RABBITMQ_HOST:localhost}
    port: ${RABBITMQ_PORT:5672}
    username: ${RABBITMQ_USER:shop}
    password: ${RABBITMQ_PASSWORD:shop}
    publisher-confirm-type: correlated
    publisher-returns: true
    listener:
      simple:
        default-requeue-rejected: false
```

`ShopOrderService.createOrder` writes `shop_orders` (`PENDING`) and `outbox_events` in one `@Transactional` commit, and `RabbitOutboxPoller` relays unpublished rows using `FOR UPDATE SKIP LOCKED`—marking a row `published = true` **only after RabbitMQ returns a positive publisher confirm (`confirm.ack() == true`)**:

```java
@Scheduled(fixedDelayString = "${outbox.poll-interval:1000}")
@Transactional
public void publishPending() {
    for (OutboxEvent event : repository.lockNextUnpublished(batchSize)) {
        try {
            CorrelationData correlation = new CorrelationData(event.getEventId());
            rabbitTemplate.convertAndSend(
                    event.getExchangeName(),
                    event.getRoutingKey(),
                    event.getPayload(),
                    message -> {
                        message.getMessageProperties().setDeliveryMode(MessageDeliveryMode.PERSISTENT);
                        message.getMessageProperties().setContentType(MessageProperties.CONTENT_TYPE_JSON);
                        message.getMessageProperties().setMessageId(event.getEventId());
                        return message;
                    },
                    correlation);
            CorrelationData.Confirm confirm = correlation.getFuture().get(10, TimeUnit.SECONDS);
            if (!confirm.ack()) {
                LOGGER.error(
                        "RabbitMQ NACKed outbox event {} ({}); retrying on next poll",
                        event.getEventId(),
                        confirm.reason());
                return;
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            LOGGER.warn("Outbox relay interrupted before event {} was confirmed", event.getEventId());
            return;
        } catch (Exception e) {
            LOGGER.error("Outbox publish failed for event {}; retrying on next poll", event.getEventId(), e);
            return;
        }
        event.markPublished();
    }
}
```

That `correlation.getFuture().get(...)` + `confirm.ack()` check is the exact RabbitMQ equivalent of `kafka.send(...).get()` with `acks=all`.

#### 2. Native DLX + TTL Delayed Retries & Bounded `x-death` Counting

Instead of creating separate consumer groups and topic chains for retries, `RabbitTopologyConfig` declares three Quorum Queues wired via Dead-Letter Exchanges (DLX) and queue TTL:

```java
@Bean
Queue shopQueue() {
    return QueueBuilder.durable(SHOP_QUEUE)
            .quorum()
            .deadLetterExchange(SHOP_RETRY_EXCHANGE)
            .deadLetterRoutingKey(SHOP_RETRY_ROUTING_KEY)
            .build();
}

@Bean
Queue shopRetryQueue(@Value("${shop.rabbit.retry-ttl-ms:1000}") int retryTtlMs) {
    return QueueBuilder.durable(SHOP_RETRY_QUEUE)
            .quorum()
            .ttl(retryTtlMs)
            .deadLetterExchange(SHOP_EXCHANGE)
            .deadLetterRoutingKey(SHOP_CREATED_ROUTING_KEY)
            .build();
}

@Bean
Queue shopDlq() {
    return QueueBuilder.durable(SHOP_DLQ).quorum().build();
}
```

When `ShopOrderListener` catches an exception, it inspects RabbitMQ's built-in `x-death` header to count how many times the message was already rejected from `shop.queue`:

```java
@RabbitListener(queues = RabbitTopologyConfig.SHOP_QUEUE)
public void onMessage(Message message) {
    String body = new String(message.getBody(), StandardCharsets.UTF_8);
    try {
        ShopOrderEvent event = objectMapper.readValue(body, ShopOrderEvent.class);
        processor.process(event);
    } catch (Exception ex) {
        long retries = retryCount(message, RabbitTopologyConfig.SHOP_QUEUE);
        if (retries < maxRetries) {
            LOGGER.warn(
                    "Attempt {} failed for RabbitMQ message; dead-lettering to {} for delayed retry. Reason: {}",
                    retries + 1,
                    RabbitTopologyConfig.SHOP_RETRY_QUEUE,
                    ex.getMessage());
            throw new AmqpRejectAndDontRequeueException("Routing to retry queue after failure", ex);
        }

        LOGGER.error(
                "Max retries ({}) exhausted for RabbitMQ message; routing to {}. Reason: {}",
                maxRetries,
                RabbitTopologyConfig.SHOP_DLQ,
                ex.getMessage());
        publishToDlq(body, message, retries, ex);
    }
}

static long retryCount(Message message, String queueName) {
    List<Map<String, ?>> xDeath = message.getMessageProperties().getXDeathHeader();
    if (xDeath == null) {
        return 0;
    }
    long count = 0;
    for (Map<String, ?> entry : xDeath) {
        if (queueName.equals(String.valueOf(entry.get("queue")))
                && "rejected".equals(String.valueOf(entry.get("reason")))) {
            Object rawCount = entry.get("count");
            if (rawCount instanceof Number number) {
                count += number.longValue();
            }
        }
    }
    return count;
}
```

While `retries < maxRetries` (default `2`, giving 1 initial attempt + 2 delayed retries), throwing `AmqpRejectAndDontRequeueException` NACKs the message with `requeue=false`: RabbitMQ moves it to `shop.retry.1s`, holds it for `1000ms` without blocking `shop.queue`, and automatically expires it back to `shop.exchange -> shop.queue`. Once `retries >= maxRetries`, the listener explicitly publishes the payload—enriched with `x-retry-count` and `x-exception-message` headers and verified by publisher confirms—to `shop.dlx -> shop.dlq`, then ACKs the original message.

#### 3. The Exact Same Broker-Agnostic Idempotency (`ShopOrderProcessor`)

Look at `ShopOrderProcessor` in `shop-rabbitmq`:

```java
@Transactional
public boolean process(ShopOrderEvent event) {
    if (event.eventId() == null || processedRepository.claim(event.eventId()) == 0) {
        LOGGER.info("Skipping duplicate or missing eventId: {}", event.eventId());
        return false;
    }

    ShopOrder order = orderRepository
            .findByIdentifier(event.identifier())
            .orElseThrow(() -> new IllegalStateException("Unknown shop order " + event.identifier()));

    order.markSuccess();
    orderRepository.save(order);
    LOGGER.info("Processed RabbitMQ event {} for order [{}] -> SUCCESS", event.eventId(), event.identifier());
    return true;
}
```

Where `processedRepository.claim` is the exact same native SQL from Part 1:

```sql
insert into processed_events (event_id, processed_at)
values (:eventId, now())
on conflict (event_id) do nothing
```

If processing throws (e.g., `Unknown shop order`), PostgreSQL rolls back **both** the order mutation and the `processed_events` claim so the delayed DLX retry can succeed later. Once it commits, any duplicate delivery is silently ignored. The core reliability primitives—Transactional Outbox, atomic `ON CONFLICT DO NOTHING` deduplication, and bounded dead-lettering—belong to your application and database, not to Kafka.

---

## Testing End-to-End

### 1. Inspecting, Redriving, and Discarding DLT Events (`/admin/dlt`)

Start the base infrastructure and services:

```bash
docker compose up -d
mvn -f shop-api/pom.xml spring-boot:run
mvn -f shop-validator/pom.xml spring-boot:run
mvn -f shop-payment/pom.xml spring-boot:run
```

Trigger a dead-lettered event in `shop-api` by publishing a status update for a non-existent order to `SHOP_TOPIC_EVENT` (it exhausts 4 attempts and lands in `dead_letter_events` as `UNRESOLVED`):

```bash
docker compose exec -T kafka /opt/kafka/bin/kafka-console-producer.sh \
  --bootstrap-server localhost:9092 \
  --topic SHOP_TOPIC_EVENT \
  --property parse.key=true \
  --property key.separator=: <<< 'missing-order-001:{"eventId":"evt-dlt-1","identifier":"missing-order-001","dateShop":"2026-12-22","status":"SUCCESS","buyerIdentifier":"buyer-123","items":[]}'
```

Wait a few seconds for retries to exhaust, then list unresolved DLT events (works identically on `http://localhost:8080/admin/dlt` for `shop-api` and `http://localhost:8081/admin/dlt` for `shop-validator`):

```bash
curl -s http://localhost:8080/admin/dlt | jq
```

You'll see the captured `id`, `originalTopic` (`SHOP_TOPIC_EVENT`), `dltTopic` (`SHOP_TOPIC_EVENT-dlt`), raw JSON `payload`, `exceptionMessage`, and `status: "UNRESOLVED"`.

Once the underlying issue is fixed, redrive by UUID:

```bash
curl -i -X POST http://localhost:8080/admin/dlt/<DLT_UUID>/redrive
```

Or discard an unrecoverable record (which in `shop-api` also moves any matching stuck `PENDING` order to `ERROR`):

```bash
curl -i -X POST http://localhost:8080/admin/dlt/<DLT_UUID>/discard
```

Re-calling `/redrive` or `/discard` on the same `<DLT_UUID>` immediately returns **`HTTP/1.1 409 Conflict`**.

### 2. Switching `shop-api` from Polling to Debezium CDC

Start the stack with the `cdc` profile so Debezium Server 3.0 attaches to PostgreSQL 17's logical WAL:

```bash
docker compose --profile cdc up -d
```

Start `shop-api` with the `cdc` Spring profile (`outbox.poller.enabled=false`), alongside `shop-validator` and `shop-payment`:

```bash
mvn -f shop-api/pom.xml spring-boot:run -Dspring-boot.run.profiles=cdc
mvn -f shop-validator/pom.xml spring-boot:run
mvn -f shop-payment/pom.xml spring-boot:run
```

Submit an order to `POST /shop`:

```bash
curl -i -X POST http://localhost:8080/shop \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: cdc-order-001" \
  -d '{
    "buyerIdentifier": "buyer-123",
    "items": [
      {
        "productIdentifier": "123456789",
        "amount": 1,
        "price": 49.90
      }
    ]
  }'
```

Even with `OutboxPoller` completely absent from the Spring context, Debezium streams the `outbox_events` insert from the PostgreSQL WAL straight to `SHOP_TOPIC`, and `GET http://localhost:8080/shop` settles to `SUCCESS` without waiting for a 1-second poll tick.

### 3. Running the Standalone RabbitMQ Module (`shop-rabbitmq`)

Start PostgreSQL 17 and RabbitMQ 4 (Management UI at `http://localhost:15672`, credentials `shop` / `shop`):

```bash
docker compose --profile rabbitmq up -d
mvn -f shop-rabbitmq/pom.xml spring-boot:run
```

Create an order and inspect its status:

```bash
curl -i -X POST http://localhost:8084/rabbit/orders \
  -H "Content-Type: application/json" \
  -d '{"buyerIdentifier": "buyer-rabbit-1"}'

curl -s http://localhost:8084/rabbit/orders | jq
```

`ShopOrderService` persists the `PENDING` order and outbox row in `shop_rabbitmq`, `RabbitOutboxPoller` publishes to `shop.exchange` with publisher confirms, and `ShopOrderListener` consumes from the `shop.queue` Quorum Queue and transitions the order to `SUCCESS`.

### 4. Automated Integration Tests (`mvn test` — 27/27 Passing)

Running `mvn test` from the repository root executes **27 Testcontainers integration tests** across all four modules (PostgreSQL 17, Embedded Kafka, and RabbitMQ 4 Testcontainers):

```bash
mvn test
```

| Module | Tests | What Is Verified |
| :--- | :---: | :--- |
| **`shop-api`** | **11** | `OutboxPollerConditionTest` (2): bean enabled by default and disabled when `outbox.poller.enabled=false`. `ShopApiIntegrationTest` (9): outbox single-JSON relay, `FOR UPDATE SKIP LOCKED` concurrent polling, 10-thread `Idempotency-Key` concurrency + `422`/`409` contracts, terminal status monotonicity, poison-pill DLT quarantine, `/admin/dlt/{id}/redrive` recovery + `409` on repeat, and `/admin/dlt/{id}/discard` transitioning stuck `PENDING` orders to `ERROR`. |
| **`shop-validator`** | **6** | `ShopValidatorIntegrationTest` (6): duplicate `eventId` idempotency, atomic multi-item reservation rollback, idempotent `COMPENSATE:<eventId>` inventory restoration, poison-pill quarantine, processing failure DLT persistence, and `/admin/dlt/{id}/redrive` sending raw JSON cleanly through `DelegatingByTopicSerializer` + `409` on repeat. |
| **`shop-payment`** | **6** | `ShopPaymentIntegrationTest` (4): zero-sum double-entry ledger settlement, untouched balances on insufficient funds, duplicate replay safety, poison-pill quarantine. `SagaEndToEndIntegrationTest` (2): full 3-service happy path (`PENDING -> SUCCESS`) and compensating Saga (`PENDING -> ERROR` with restored stock). |
| **`shop-rabbitmq`** | **4** | `ShopRabbitMqIntegrationTest` (4): Quorum Queue (`x-queue-type: quorum`) assertions on all 3 queues, transactional outbox + publisher confirms + duplicate `eventId` deduplication, transient failure delayed retry via `shop.retry.1s` TTL recovering to `SUCCESS`, and permanent failure exhausting `x-death` retries and landing in `shop.dlq` with `x-retry-count` and `x-exception-message` headers. |

---

## Conclusion & Architecture Decision Matrix

Over three posts, we took a fragile Kafka demo and rebuilt it piece by piece around explicit failure modes:

- **Part 1** eliminated dual writes, non-idempotent inventory updates, and poison-pill partition wedges inside the Kafka boundary.
- **Part 2** closed duplicate HTTP retries at the API edge, replaced mutable balances with a zero-sum Double-Entry Ledger, and prevented inventory leaks via compensating Sagas.
- **Part 3** closed the operational loop: giving on-call engineers auditable DLT inspection/redrive/discard workflows, showing how to swap `SKIP LOCKED` polling for Debezium WAL streaming when latency or DB load demands it, and proving with `shop-rabbitmq` that the core reliability patterns translate cleanly to RabbitMQ Quorum Queues when you don't need Kafka's log semantics.

Use the matrix below when choosing these trade-offs for your own systems:

| Decision Area | Option A | Option B | Rule of Thumb |
| :--- | :--- | :--- | :--- |
| **Outbox Relay** | **Polling (`FOR UPDATE SKIP LOCKED`)**<br>Zero extra infra; simple failure modes; adds ~0.5–1s latency and periodic DB queries/updates. | **Debezium CDC (PostgreSQL WAL)**<br>Millisecond latency; no polling queries; requires operating Debezium and monitoring replication slot WAL disk lag (`max_slot_wal_keep_size`). | Start with `SKIP LOCKED` polling. Move to Debezium CDC only when relay latency (<100 ms) or DB polling load becomes a measured bottleneck. |
| **Message Broker** | **Apache Kafka**<br>Durable partitioned commit log; multiple independent consumer groups; replay from offset; higher operational and topic-retry complexity. | **RabbitMQ Quorum Queues**<br>Raft-replicated work queues; native DLX + TTL delayed retries; per-message ACK/NACK and `x-death` headers; no log replay after ACK. | Pick **Kafka** for event streaming, audit/analytics fan-out, and high-throughput partitioned logs. Pick **RabbitMQ** for transactional task/order queues with simple retry/DLQ semantics. |
| **Distributed Workflow** | **Choreographed Sagas**<br>Services react to domain events (`STOCK_RESERVED`, `PAYMENT_FAILED`); decoupled and lightweight for 2–3 steps; hard to trace or time out as steps grow. | **Orchestrated Sagas (e.g., Temporal / State Machine)**<br>Centralized workflow state, native timeouts, clear visibility into stuck orders; introduces an orchestrator dependency. | Use **choreography** for linear 2–3 step flows. Switch to **orchestration** once you pass 3–4 services, need business timeouts, or manage branching compensations. |

Every broker—Kafka, RabbitMQ, or SQS—gives you at-least-once delivery at best. Reliable distributed systems aren't bought by picking a fancier broker; they are built on **transactional outboxes, atomic idempotency keys, explicit compensation, and boring operational runbooks** for the day things inevitably land in the dead-letter queue.
