---
title: "Zero-Broker Messaging in Java: Request-Reply, Queues, and Pub-Sub with ZeroMQ"
date: "2027-03-07"
excerpt: "Learn how to implement low-latency, brokerless inter-process messaging in Java using JeroMQ across three fundamental patterns: Request-Reply, Work Queues (Push-Pull), and Topics (Pub-Sub)."
category: "engineering"
author: "Tiago"
draft: false
---

Traditional enterprise messaging almost always starts with deploying a dedicated message broker—such as RabbitMQ, Apache Kafka, or ActiveMQ. While brokers excel at durable storage, complex routing, and guaranteed delivery across distributed teams, they also introduce operational overhead, network hops, and infrastructure costs that are often unnecessary for lightweight inter-process communication (IPC) or local pipelines.

**ZeroMQ** (via its pure-Java implementation, **JeroMQ**) takes a fundamentally different approach. Instead of acting as a standalone server, it operates as an embeddable concurrency and networking library that gives you "smart sockets" capable of handling framing, reconnection, and load balancing directly in memory—with zero external infrastructure.

In this lab note, we will build and test the three core messaging patterns in Java using modern `ZContext` resource management: **Request-Reply**, **Work Queues**, and **Publish-Subscribe**.

## Architecture

Unlike traditional message brokers where both producers and consumers connect to a central server, ZeroMQ establishes direct peer-to-peer TCP (or in-process/IPC) connections between sockets. Depending on the socket types you pair together, ZeroMQ automatically shapes the traffic flow:

* **Request-Reply (`REQ` / `REP`):** Synchronous, lock-step remote procedure calls (1-to-1).
* **Pipeline / Work Queues (`PUSH` / `PULL`):** Asynchronous task distribution with automatic round-robin load balancing across workers.
* **Publish-Subscribe (`PUB` / `SUB`):** Topic-filtered broadcast where publishers fan out messages to all matching subscribers.

```mermaid
flowchart LR
    subgraph ReqRep ["1. Request-Reply (Synchronous RPC)"]
        direction LR
        C1["Client (REQ)"] <-->|"TCP :5555"| S1["Server (REP)"]
    end

    subgraph Pipeline ["2. Work Queue (Round-Robin Load Balancing)"]
        direction LR
        P["Producer (PUSH)"] -->|"TCP :5557"| W1["Worker 1 (PULL)"]
        P -->|"TCP :5557"| W2["Worker 2 (PULL)"]
    end

    subgraph PubSub ["3. Topics (Filtered Broadcast)"]
        direction LR
        PUB["Publisher (PUB)"] -->|"Topic 'A'"| SUBA["Subscriber A (SUB)"]
        PUB -->|"Topic 'B'"| SUBB["Subscriber B (SUB)"]
    end
```
*Figure 1: The three core ZeroMQ socket topologies implemented in Java without an intermediary broker.*

## Building Components

### 1. Configuring the Maven Project (`pom.xml`)

Because JeroMQ is a pure-Java port of `libzmq`, you do not need to install native C libraries on your machine. Add the `jeromq` dependency to your `pom.xml`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 http://maven.apache.org/xsd/maven-4.0.0.xsd">
    <modelVersion>4.0.0</modelVersion>

    <groupId>io.tiago</groupId>
    <artifactId>zeromq-patterns</artifactId>
    <version>1.0-SNAPSHOT</version>

    <properties>
        <maven.compiler.source>21</maven.compiler.source>
        <maven.compiler.target>21</maven.compiler.target>
        <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    </properties>

    <dependencies>
        <dependency>
            <groupId>org.zeromq</groupId>
            <artifactId>jeromq</artifactId>
            <version>0.6.0</version>
        </dependency>
    </dependencies>
</project>
```

> **Resource Management Tip:** Always wrap `ZContext` in a `try-with-resources` block. `ZContext` tracks all sockets created from it and cleanly closes them alongside the underlying I/O threads upon exit.

---

### 2. Pattern 1: Request-Reply (`io.tiago.zero.rpc`)

The `REQ`/`REP` socket pair enforces a strict synchronous state machine: **Send → Receive → Send → Receive**. The client sends a request and blocks until the server replies, while the server receives a request and must send a response before reading the next message.

#### `ServerRequestReply.java`

```java
package io.tiago.zero.rpc;

import org.zeromq.SocketType;
import org.zeromq.ZContext;
import org.zeromq.ZMQ;

public class ServerRequestReply {

    public static void main(String[] args) {
        try (ZContext context = new ZContext()) {
            ZMQ.Socket socket = context.createSocket(SocketType.REP);
            socket.bind("tcp://*:5555");

            while (!Thread.currentThread().isInterrupted()) {
                String request = socket.recvStr();
                if (request == null) break;

                System.out.println("Received: [" + request + "]");
                socket.send("Hi from server!");
            }
        }
    }
}
```

#### `ClientRequestReply.java`

Because `send()` in ZeroMQ queues messages asynchronously in memory without blocking, a client calling `recvStr()` will block indefinitely if the server is offline or stalls before replying. To prevent hung threads, configure `setReceiveTimeOut` and `setLinger(0)` on the client socket:

```java
package io.tiago.zero.rpc;

import org.zeromq.SocketType;
import org.zeromq.ZContext;
import org.zeromq.ZMQ;

public class ClientRequestReply {

    private static final int REQUEST_TIMEOUT_MS = 2500;

    public static void main(String[] args) {
        try (ZContext context = new ZContext()) {
            ZMQ.Socket requester = context.createSocket(SocketType.REQ);
            requester.setReceiveTimeOut(REQUEST_TIMEOUT_MS);
            requester.setLinger(0); // Prevents context close from hanging on unsent messages
            requester.connect("tcp://localhost:5555");

            requester.send("Hi There!");
            String reply = requester.recvStr();

            if (reply == null) {
                System.err.println("Timeout: server did not respond within " + REQUEST_TIMEOUT_MS + "ms.");
                requester.close();
                return;
            }

            System.out.println("Acknowledged...");
            System.out.println(reply);
        }
    }
}
```

> **Handling `REQ` Socket State (`EFSM`):** If `recvStr()` times out and returns `null`, the `REQ` socket remains stuck in a "waiting for reply" state. Calling `send()` again on that same socket will throw a `ZMQException (EFSM - Operation cannot be accomplished in current state)`. In retry loops (known as the **Lazy Pirate** pattern), always close the timed-out socket and create a fresh one before retrying.

---

### 3. Pattern 2: Work Queues (`io.tiago.zero.queues`)

When you need to distribute tasks asynchronously across multiple workers without waiting for a response, ZeroMQ uses the **Pipeline** pattern (`PUSH` and `PULL`). If you launch two or more instances of `QueueWorker`, ZeroMQ automatically load-balances incoming tasks in round-robin fashion.

#### `QueueProducer.java`

```java
package io.tiago.zero.queues;

import org.zeromq.SocketType;
import org.zeromq.ZContext;
import org.zeromq.ZMQ;

import java.util.concurrent.ThreadLocalRandom;

public class QueueProducer {

    public static void main(String[] args) throws InterruptedException {
        try (ZContext context = new ZContext()) {
            ZMQ.Socket sender = context.createSocket(SocketType.PUSH);
            sender.bind("tcp://*:5557");

            System.out.println("Producer ready. Press Ctrl+C to stop.");
            // Brief pause to allow workers to establish connections before pushing
            Thread.sleep(1000);

            int taskId = 1;
            while (!Thread.currentThread().isInterrupted()) {
                int workloadMs = ThreadLocalRandom.current().nextInt(200, 1000);
                String task = String.format("Task #%03d (workload: %dms)", taskId++, workloadMs);

                System.out.println("Pushing: " + task);
                sender.send(task);
                Thread.sleep(300);
            }
        }
    }
}
```

#### `QueueWorker.java`

```java
package io.tiago.zero.queues;

import org.zeromq.SocketType;
import org.zeromq.ZContext;
import org.zeromq.ZMQ;

public class QueueWorker {

    public static void main(String[] args) throws InterruptedException {
        String workerName = "Worker-" + ProcessHandle.current().pid();

        try (ZContext context = new ZContext()) {
            ZMQ.Socket receiver = context.createSocket(SocketType.PULL);
            receiver.connect("tcp://localhost:5557");

            System.out.println(workerName + " waiting for tasks...");

            while (!Thread.currentThread().isInterrupted()) {
                String task = receiver.recvStr();
                if (task == null) break;

                System.out.println(workerName + " received -> " + task);

                // Simulate processing workload
                Thread.sleep(500);
            }
        }
    }
}
```

---

### 4. Pattern 3: Publish-Subscribe (`io.tiago.zero.pubsub`)

For topic-based broadcasting, a `PUB` socket emits messages while `SUB` sockets filter incoming frames by byte prefix. In JeroMQ, filtering happens efficiently on the subscriber side (and over TCP on newer protocol versions), ensuring each worker only processes topics it cares about.

#### `Publisher.java`

```java
package io.tiago.zero.pubsub;

import org.zeromq.SocketType;
import org.zeromq.ZContext;
import org.zeromq.ZMQ;

import java.util.concurrent.ThreadLocalRandom;

public class Publisher {

    public static void main(String[] args) throws InterruptedException {
        try (ZContext context = new ZContext()) {
            ZMQ.Socket pub = context.createSocket(SocketType.PUB);
            pub.bind("tcp://*:12345");

            // Mitigate the "Slow Joiner" syndrome during local startup
            Thread.sleep(500);

            while (!Thread.currentThread().isInterrupted()) {
                char topic = (char) ('A' + ThreadLocalRandom.current().nextInt(10));
                int payload = ThreadLocalRandom.current().nextInt(100_000);
                String msg = String.format("%c-%05d", topic, payload);

                System.out.println("Sending: " + msg);
                pub.send(msg);
                Thread.sleep(500);
            }
        }
    }
}
```

#### `SubscriberA.java`

```java
package io.tiago.zero.pubsub;

import org.zeromq.SocketType;
import org.zeromq.ZContext;
import org.zeromq.ZMQ;

public class SubscriberA {

    public static void main(String[] args) {
        try (ZContext context = new ZContext()) {
            ZMQ.Socket sub = context.createSocket(SocketType.SUB);
            sub.connect("tcp://localhost:12345");
            sub.subscribe("A".getBytes(ZMQ.CHARSET));

            while (!Thread.currentThread().isInterrupted()) {
                String msg = sub.recvStr();
                if (msg == null) break;
                System.out.println("SUB [Topic A]: " + msg);
            }
        }
    }
}
```

#### `SubscriberB.java`

```java
package io.tiago.zero.pubsub;

import org.zeromq.SocketType;
import org.zeromq.ZContext;
import org.zeromq.ZMQ;

public class SubscriberB {

    public static void main(String[] args) {
        try (ZContext context = new ZContext()) {
            ZMQ.Socket sub = context.createSocket(SocketType.SUB);
            sub.connect("tcp://localhost:12345");
            sub.subscribe("B".getBytes(ZMQ.CHARSET));

            while (!Thread.currentThread().isInterrupted()) {
                String msg = sub.recvStr();
                if (msg == null) break;
                System.out.println("SUB [Topic B]: " + msg);
            }
        }
    }
}
```

> **Watch out for the Slow Joiner Syndrome:** In ZeroMQ's Pub-Sub pattern, TCP handshakes happen asynchronously in the background. If a publisher binds and immediately starts sending messages, subscribers connecting at the exact same millisecond will miss the initial frames. In production systems, coordinate startup with a synchronization socket or design consumers to tolerate missed initial state.

## Running and Testing End-to-End

Compile the project once with Maven:

```bash
mvn compile
```

Open separate terminal windows to observe each topology in action:

1. **Test Request-Reply:**
   ```bash
   mvn exec:java -Dexec.mainClass="io.tiago.zero.rpc.ServerRequestReply"
   mvn exec:java -Dexec.mainClass="io.tiago.zero.rpc.ClientRequestReply"
   ```

2. **Test Work Queues (start two workers to see round-robin distribution):**
   ```bash
   mvn exec:java -Dexec.mainClass="io.tiago.zero.queues.QueueWorker"
   mvn exec:java -Dexec.mainClass="io.tiago.zero.queues.QueueWorker"
   mvn exec:java -Dexec.mainClass="io.tiago.zero.queues.QueueProducer"
   ```

3. **Test Pub-Sub Topics:**
   ```bash
   mvn exec:java -Dexec.mainClass="io.tiago.zero.pubsub.SubscriberA"
   mvn exec:java -Dexec.mainClass="io.tiago.zero.pubsub.SubscriberB"
   mvn exec:java -Dexec.mainClass="io.tiago.zero.pubsub.Publisher"
   ```

## Trade-offs: When to Use ZeroMQ vs. a Message Broker

Because ZeroMQ keeps messages strictly in memory buffers rather than persisting them to disk, reliability is your application's responsibility rather than an infrastructure guarantee.

| Dimension | ZeroMQ (JeroMQ) | Traditional Brokers (RabbitMQ / Kafka) |
| :--- | :--- | :--- |
| **Infrastructure Footprint** | Zero (single `.jar` dependency) | Requires dedicated servers or containers |
| **Latency** | Microseconds (direct peer-to-peer) | Milliseconds (extra network hop via broker) |
| **Durability & Power Outages** | Volatile in-memory buffers (messages lost on crash) | Disk-backed persistence and replication |
| **Network Recovery** | Automatic TCP reconnect; timeouts must be coded manually | Managed consumer groups, retries, and dead-letter queues |

### Practical Rule of Thumb

* **Choose ZeroMQ** when messages represent **ephemeral telemetry, real-time streams, or local IPC**—such as sensor readings, live market ticks, video frames routed to a local AI worker, or scientific compute grids (like Jupyter kernels) where losing an outdated frame matters less than microsecond latency.
* **Choose a Message Broker** when messages represent **irreversible business transactions**—such as payment processing, order creation, or audit logs where disk durability and guaranteed delivery across service restarts are non-negotiable.

## Final Thoughts

ZeroMQ doesn't replace Kafka or RabbitMQ for durable enterprise event streaming, nor does it try to. Instead, it fills an important architectural gap: giving Java developers sub-millisecond, zero-infrastructure messaging whenever local speed and simplicity matter more than disk persistence.
