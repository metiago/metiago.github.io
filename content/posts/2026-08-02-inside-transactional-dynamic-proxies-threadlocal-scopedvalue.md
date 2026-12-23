---
title: "Inside @Transactional: How Dynamic Proxies and ThreadLocal Actually Bind State"
date: "2026-08-02"
excerpt: "Strip away Spring's declarative magic by building a minimal transaction interceptor from scratch using Java dynamic proxies, ThreadLocal, and ScopedValue—and benchmark their memory behavior across 10,000 virtual threads."
category: "engineering"
author: "Tiago"
draft: false
---

If you have ever written a Spring application, you have written something like this:

```java
@Transactional
public void processOrder(Order order) {
    orderRepository.save(order);      // How does this know which DB connection to use?
    paymentRepository.charge(order);  // How does it join the EXACT same transaction?
}
```

Notice what is missing from those method signatures: there is no `Connection` or `TransactionContext` object being passed around. Yet if `paymentRepository.charge()` throws an exception, `orderRepository.save()` rolls back automatically.

Frameworks don't run on magic. Beneath the declarative `@Transactional` annotation lies a combination of **runtime dynamic proxies** and **thread-bound hash maps**. While this architecture works well for traditional thread pools when properly cleaned up, it introduces silent memory leaks and cross-request data bleed when `.remove()` is forgotten—and architectural friction when scaling to thousands of Virtual Threads.

In this post, we will translate Spring's internals into pure Java, build a minimal transaction interceptor from scratch using `java.lang.reflect.Proxy`, and inspect the JVM heap on **Java 25** to compare `ThreadLocal` against `ScopedValue`.

## Architecture: Translating Spring into Pure Java

When Spring injects a `@Transactional` bean via `@Autowired`, it does not hand you a direct reference to your target class. Instead, it wraps your bean inside a **Dynamic Proxy** (using JDK Dynamic Proxies when an interface is present, or CGLIB subclassing otherwise).

Before we write any code, here is how Spring's internal components map directly to standard JDK primitives:

| Spring Component | Pure Java Equivalent | Role in Transaction Lifecycle |
| :--- | :--- | :--- |
| `@Autowired PaymentService` | `java.lang.reflect.Proxy` | Intercepts incoming method calls before they reach your business logic |
| `TransactionInterceptor` | `InvocationHandler` | Opens the transaction before invocation and commits/rolls back afterward |
| `TransactionSynchronizationManager` | `ThreadLocal<TxContext>` | Acts as a private "pocket" on the current `Thread` holding the active connection |

Under the hood, `ThreadLocal` does not store data inside the `ThreadLocal` instance itself. Instead, every `java.lang.Thread` holds a package-private field called `threadLocals` of type `ThreadLocal.ThreadLocalMap`. Your `ThreadLocal` instance is merely used as a weak-referenced key inside that thread's internal array:

* **Before invocation:** The proxy opens a transaction and binds `TxContext` to the current thread's `ThreadLocalMap`.
* **Invocation:** The proxy delegates execution to your actual business method, where downstream repositories read the state statically from the current thread.
* **After invocation:** The proxy commits or rolls back, and—crucially—clears the thread-bound reference via `.remove()`.

```mermaid
sequenceDiagram
    autonumber
    actor Caller
    participant Proxy as Dynamic Proxy<br/>(InvocationHandler)
    participant Map as Thread.threadLocals<br/>(ThreadLocalMap)
    participant Target as PaymentServiceImpl

    Caller->>+Proxy: process()
    Note over Proxy: Detects @CustomTransactional
    Proxy->>Map: TL_CONTEXT.set(TxContext)
    Proxy->>+Target: method.invoke(target, args)
    Target->>Map: TL_CONTEXT.get()
    Map-->>Target: TxContext (100 KB payload)
    Target-->>-Proxy: void
    alt CLEAN mode
        Proxy->>Map: TL_CONTEXT.remove()
    else LEAK mode
        Note over Map: Reference remains pinned in pooled Thread
    end
    Proxy-->>-Caller: return
```
*Figure 1: State binding lifecycle inside a dynamic proxy interceptor using ThreadLocalMap.*

### Why This Explains Classic `@Transactional` Pitfalls

Once you see that state lives inside an external proxy wrapper plus a thread-bound map, two notorious Spring behaviors stop looking like framework quirks and become obvious architectural consequences:

* **Self-invocation (`this.method()`) bypasses transactions:** Calling another `@Transactional` method inside the same class invokes the raw target object directly (`this`), completely skipping the outer proxy that runs `ThreadLocal.set()`.
* **Spawning new threads loses the transaction:** Offloading work via `@Async` or `new Thread()` moves execution to a worker thread with an empty `ThreadLocalMap`, leaving downstream repository calls without an active transaction context.

## Building the Experiment

To observe this behavior without framework noise, we will implement a self-contained single-file source-code program (`TransactionLab.java`) targeting **Java 25**. Apart from `main()`, the interfaces and proxy wiring below mirror what Spring builds for your `@Service` beans at startup.

### 1. Defining the Proxy and Context Holders

Each simulated transaction allocates a `100 KB` payload (`TxContext`) so heap retention is immediately visible during memory inspection. Notice that our fixed pool uses **200 threads**—the exact default worker pool size in Apache Tomcat (`server.tomcat.threads.max=200`).

We implement three distinct execution modes inside our `InvocationHandler`:

* **`LEAK`:** Sets `ThreadLocal` without calling `.remove()`.
* **`CLEAN`:** Wraps execution in a `try / finally` block calling `TL_CONTEXT.remove()`.
* **`SCOPED`:** Uses Java's `ScopedValue`, which binds immutable state strictly to the dynamic scope of a method call—eliminating manual cleanup.

> **Pro tip on proxy exceptions and executor shutdown:**
> 1. `Method.invoke()` wraps any exception thrown by the target method inside an `InvocationTargetException`. Real transaction interceptors unwrap `e.getCause()` so rollback rules inspect the actual business exception.
> 2. Notice the `CountDownLatch` in `main()`. In Java 19+, using `try (var executor = Executors.newFixedThreadPool(200))` automatically terminates all pooled worker threads at the end of the block, masking leaks. Using a latch lets us wait for all `10,000` tasks to finish while keeping the 200 worker threads alive—just like a real Tomcat servlet container.

```java
import java.lang.annotation.*;
import java.lang.reflect.*;
import java.util.UUID;
import java.util.concurrent.*;

public class TransactionLab {

    @Retention(RetentionPolicy.RUNTIME)
    @Target(ElementType.METHOD)
    @interface CustomTransactional {}

    // 100 KB payload per transaction to make heap retention obvious
    record TxContext(String txId, byte[] heavyPayload) {
        static TxContext create() {
            return new TxContext(UUID.randomUUID().toString(), new byte[100 * 1024]);
        }
    }

    static final ThreadLocal<TxContext> TL_CONTEXT = new ThreadLocal<>();
    static final ScopedValue<TxContext> SV_CONTEXT = ScopedValue.newInstance();

    interface PaymentService {
        @CustomTransactional
        void process();
    }

    static class PaymentServiceImpl implements PaymentService {
        @Override
        public void process() {
            // Reads the active transaction without receiving any method parameters
            TxContext ctx = SV_CONTEXT.isBound() ? SV_CONTEXT.get() : TL_CONTEXT.get();
            if (ctx == null) throw new IllegalStateException("No active transaction!");
        }
    }

    private static Object invokeUnwrapped(Method method, Object target, Object[] args) throws Throwable {
        try {
            return method.invoke(target, args);
        } catch (InvocationTargetException e) {
            throw e.getCause(); // Unwrap the real business exception for rollback rules
        }
    }

    static PaymentService createProxy(PaymentService target, String mode) {
        return (PaymentService) Proxy.newProxyInstance(
            target.getClass().getClassLoader(),
            new Class<?>[]{PaymentService.class},
            (proxy, method, args) -> {
                if (!method.isAnnotationPresent(CustomTransactional.class)) {
                    return invokeUnwrapped(method, target, args);
                }

                TxContext tx = TxContext.create();

                return switch (mode) {
                    case "LEAK" -> {
                        TL_CONTEXT.set(tx);
                        // Intentional bug: missing try/finally with TL_CONTEXT.remove()
                        yield invokeUnwrapped(method, target, args);
                    }
                    case "CLEAN" -> {
                        TL_CONTEXT.set(tx);
                        try {
                            yield invokeUnwrapped(method, target, args);
                        } finally {
                            TL_CONTEXT.remove();
                        }
                    }
                    case "SCOPED" -> ScopedValue.where(SV_CONTEXT, tx).call(() -> {
                        try {
                            return invokeUnwrapped(method, target, args);
                        } catch (Throwable t) {
                            throw (t instanceof RuntimeException re) ? re : new RuntimeException(t);
                        }
                    });
                    default -> throw new IllegalArgumentException("Invalid mode");
                };
            }
        );
    }

    public static void main(String[] args) throws Exception {
        String mode = args.length > 0 ? args[0].toUpperCase() : "LEAK";
        String poolType = args.length > 1 ? args[1].toUpperCase() : "POOL";
        PaymentService service = createProxy(new PaymentServiceImpl(), mode);

        int tasks = 10_000;
        CountDownLatch latch = new CountDownLatch(tasks);

        // 200 platform threads mirrors Tomcat's default worker thread pool
        ExecutorService executor = poolType.equals("VIRTUAL")
                ? Executors.newVirtualThreadPerTaskExecutor()
                : Executors.newFixedThreadPool(200);

        for (int i = 0; i < tasks; i++) {
            executor.submit(() -> {
                try {
                    service.process();
                } finally {
                    latch.countDown();
                }
            });
        }

        latch.await(); // Wait for completion while keeping the thread pool alive

        System.gc();
        Thread.sleep(500);
        System.gc();

        System.out.println("Ready. Inspect PID: " + ProcessHandle.current().pid());
        Thread.sleep(60_000);
        executor.shutdown();
    }
}
```

## Running the Experiment & Results

We run `10,000` simulated transactions (`100 KB` each) and force a full Garbage Collection afterward. Then, we inspect the live heap using `jcmd <PID> GC.class_histogram` to see what survived in memory:

```bash
# 1. Fixed Thread Pool (200 threads) without calling .remove()
java TransactionLab.java LEAK POOL

# 2. Virtual Threads (10,000 tasks) with try/finally + .remove()
java TransactionLab.java CLEAN VIRTUAL

# 3. Virtual Threads (10,000 tasks) using ScopedValue
java TransactionLab.java SCOPED VIRTUAL

# Inspect live objects surviving in memory after GC
jcmd <PID> GC.class_histogram | grep -E "TxContext|ThreadLocalMap|\[B"
```

Here is the trimmed `jcmd` output annotated to highlight what stayed in memory (in JVM notation, `$` denotes an inner class, and `[B` represents `byte[]` arrays):

```text
# Scenario 1: Fixed Thread Pool (LEAK) -> 200 transactions stuck in memory!
# Rank | Instances |    Bytes  | Class Name
    3:      2410   20,984,320  [B                                     # <-- ~20.5 MB retained by the 200 heavyPayload arrays
   80:       203        4,872  java.lang.ThreadLocal$ThreadLocalMap   # <-- 200 worker thread maps + 3 JVM maps
   81:       200        4,800  TransactionLab$TxContext               # <-- 200 leaked record headers (24 B shallow size each)

# Scenario 3: Virtual Threads (SCOPED) -> 0 transactions stuck in memory!
  384:         5          120  java.lang.ThreadLocal$ThreadLocalMap   # <-- Only 5 baseline JVM maps (0 from our app)
# (Notice: TransactionLab$TxContext does not even appear — 0 instances alive!)
```

> **Note on Shallow vs. Retained Heap:** `GC.class_histogram` reports *shallow size* per class. Each `TxContext` record header takes only `24 bytes` (`200 × 24 B = 4,800 B`), while its `100 KB` `byte[]` payload lives inside `[B`, accounting for the **~20.5 MB** of retained heap.

### Summary of Memory Behavior

| Scenario | Surviving `TxContext` Objects | Memory Leaked After GC | Thread Maps Created | Takeaway |
| :--- | :--- | :--- | :--- | :--- |
| **`ThreadLocal` (no `.remove()`)** on Fixed Pool (`200` threads) | **200** (1 per thread) | **~20.5 MB** | 200 maps | **Memory Leak:** Pooled threads stay alive and hold onto their last transaction forever. |
| **`ThreadLocal` (`try/finally`)** on Virtual Threads (`10k` tasks) | **0** | **0 MB** | 10,000 maps | **Safe, but noisy:** No leak, but every virtual thread allocates its own internal map. |
| **`ScopedValue`** on Virtual Threads (`10k` tasks) | **0** | **0 MB** | **0 maps** | **Clean & Lightweight:** Automatically unbound when the method exits, with zero cleanup code. |

### Does This Still Happen in Production Today?

While Spring's own core modules (`@Transactional` and `SecurityContextHolder`) wrap every execution in battle-tested `try / finally` blocks, **this exact bug still happens frequently in real-world production systems** in three places:

1. **Custom `ThreadLocal` contexts in application code:** Teams often build custom `TenantContext`, `CorrelationId`, or `UserContext` holders inside a Spring `HandlerInterceptor` or servlet `Filter`. Forgetting `.remove()`—or placing it outside a `finally` block so an exception skips cleanup—leaves User A's data sitting inside a Tomcat worker thread (`http-nio-8080-exec-*`), ready to leak memory or bleed into User B's next request.
2. **Third-party SDKs and legacy libraries:** Custom observability agents, tracing wrappers, or legacy formatters caching heavy objects per thread without a request-end hook silently accumulate heap retention over days of uptime.
3. **Buffer bloat under Virtual Threads:** Even when `.remove()` is properly called, libraries that use `ThreadLocal` to cache heavy reusable buffers (assuming a 200-thread Tomcat pool) end up allocating tens of thousands of duplicate buffers when switched to Virtual Threads.

## Final Thoughts

While `ThreadLocal` was built for an era of long-lived platform thread pools, Java's shift toward lightweight Virtual Threads exposed its structural limits. Understanding what sits behind `@Transactional` makes it clear why `ScopedValue` is replacing thread-bound maps across modern frameworks:

* **Bounded lifetime by design:** Unlike `ThreadLocal`, which relies on human discipline (`try / finally` + `.remove()`), `ScopedValue` automatically unbinds as soon as `ScopedValue.where(...).call(...)` exits—making memory leaks and cross-request data bleed structurally impossible.
* **Immutability:** Child threads forked via `StructuredTaskScope` can inherit a `ScopedValue` safely without copying mutable hash maps or risking mid-execution state mutation.
* **Predictable virtual thread scaling:** Avoiding mutable `ThreadLocalMap` allocations across millions of short-lived virtual threads keeps memory footprint minimal and eliminates silent retention bugs.
