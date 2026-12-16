# Swift concurrency rules

Rules for Swift 6 data-race safety and structured concurrency, used by `code-review-deep`, `xcode`, `migrate-code`,
`work-issue` and `write-tests`. Cite a finding by its rule number (`SWC-07`). Each rule gives what to look for, the
default severity, and the fix. Raise the severity when the race touches money, health data or authentication; lower it
in test-only or preview-only code. A rule is a finding only when the code is reachable and the compiler does not already
reject it under the target's language mode.

Further reading, not copied here: [Swift Concurrency Agent Skill](https://github.com/AvdLee/Swift-Concurrency-Agent-Skill)
and the [Swift 6 migration guide](https://www.swift.org/migration/documentation/migrationguide/).

## Isolation

### SWC-01 UI state off the main actor

- **Severity:** High
- **Look for:** a view model, `ObservableObject` or `@Observable` class read by SwiftUI or UIKit that is not `@MainActor`,
  or that is mutated from a `Task.detached`, a background queue or a nonisolated `async` method.
- **Fix:** mark the type `@MainActor`; move only the heavy work into a nonisolated helper or an actor.

### SWC-02 Escaping the compiler with `nonisolated(unsafe)` or `@unchecked Sendable`

- **Severity:** High
- **Look for:** `nonisolated(unsafe)`, `@unchecked Sendable`, `@preconcurrency import` or `assumeIsolated` without a lock,
  an immutable value or a comment naming what makes it safe.
- **Fix:** make the state immutable, protect it with `Mutex` (Synchronization) or an actor, or keep it on one actor.
  `@preconcurrency import` is fine for a module that is not yet annotated; remove it once the module is.

### SWC-03 Shared mutable global or static state

- **Severity:** High
- **Look for:** a `static var` or global `var` read or written from more than one task or thread, including singletons
  with mutable properties.
- **Fix:** make it `let`, isolate it to `@MainActor` or a global actor, or move it into an actor.

### SWC-04 Non-Sendable value crossing an isolation boundary

- **Severity:** Medium
- **Look for:** a class instance, closure or mutable collection passed into `Task {}`, `Task.detached`, an actor method or a
  `@Sendable` closure, when the sender keeps using it afterwards.
- **Fix:** pass a value type or a `Sendable` snapshot; use `sending` parameters for values handed off once.

### SWC-05 Actor reentrancy

- **Severity:** Medium
- **Look for:** an actor method that reads state, `await`s, then writes based on the value read before the `await`
  (check-then-act across a suspension point).
- **Fix:** re-read state after the `await`, or keep the in-flight `Task` in the actor and return it to later callers.

### SWC-06 Blocking inside async code

- **Severity:** Medium
- **Look for:** `DispatchSemaphore.wait`, `DispatchGroup.wait`, `Thread.sleep`, synchronous file or network I/O, or
  `DispatchQueue.main.sync` inside an `async` function or an actor.
- **Fix:** use the `async` API, `Task.sleep`, or a continuation; never block the cooperative thread pool.

## Tasks

### SWC-07 Unstructured task that is never cancelled

- **Severity:** Medium
- **Look for:** `Task {}` stored nowhere in a view, view model or controller whose lifetime is shorter than the work, or a
  long loop with no `Task.isCancelled` / `try Task.checkCancellation()`.
- **Fix:** prefer SwiftUI's `.task` modifier or structured `async let` / task groups; otherwise keep the `Task` and cancel
  it in `deinit` or on disappear, and check cancellation inside loops.

### SWC-08 `Task.detached` without a reason

- **Severity:** Low
- **Look for:** `Task.detached` where the work needs neither a different priority nor freedom from the caller's actor.
- **Fix:** use `Task {}` (inherits actor and priority) or a nonisolated `async` function.

### SWC-09 Continuation resumed zero or two times

- **Severity:** High
- **Look for:** `withCheckedContinuation` / `withUnsafeContinuation` whose callback can return without resuming (an early
  `return`, an error path) or can be called twice.
- **Fix:** resume exactly once on every path; prefer the checked variant; wrap callback APIs that call back more than once
  in an `AsyncStream`.

### SWC-10 Task group that drops errors or results

- **Severity:** Medium
- **Look for:** `withTaskGroup` used for throwing work with `try?` inside each child, or a group whose results are never
  awaited.
- **Fix:** use `withThrowingTaskGroup` and iterate the results; cancel the group on the first failure when the rest is
  useless.

## Async sequences and observation

### SWC-11 `AsyncStream` without termination handling

- **Severity:** Medium
- **Look for:** an `AsyncStream` / `AsyncThrowingStream` that wraps a delegate, notification or timer and never sets
  `onTermination` or calls `finish()`.
- **Fix:** remove the observer in `onTermination` and finish the stream when the source ends.

### SWC-12 Strong `self` captured by a long-lived task

- **Severity:** Medium
- **Look for:** `Task { for await … in stream { self.… } }` or a repeating task stored on `self` that captures `self`
  strongly, keeping the owner alive forever.
- **Fix:** cancel the task when the owner goes away, or capture `[weak self]` and exit the loop when it is `nil`.

### SWC-13 Mixing Combine or GCD with async for the same state

- **Severity:** Low
- **Look for:** one property updated both from a Combine `sink` / `DispatchQueue` callback and from `async` code.
- **Fix:** pick one model per piece of state; bridge with `values` (Combine) or an `AsyncStream`.

## Migration and settings

### SWC-14 Strict concurrency checking off

- **Severity:** Low
- **Look for:** a target on Swift 5 mode with `SWIFT_STRICT_CONCURRENCY` unset or `minimal`, or a package without
  `swiftLanguageModes: [.v6]` / `.enableUpcomingFeature("StrictConcurrency")`.
- **Fix:** move one module at a time to `complete` checking, then to Swift 6 mode; fix warnings bottom-up from the modules
  with no dependencies.

### SWC-15 Default isolation mismatch

- **Severity:** Low
- **Look for:** an app target that sets default `MainActor` isolation (`SWIFT_DEFAULT_ACTOR_ISOLATION`) but has
  background work without `nonisolated` or `@concurrent`, or a library that sets it at all.
- **Fix:** keep default main-actor isolation for app and UI targets only; mark background work `@concurrent` or put it in
  an actor.

## Testing

### SWC-16 Async tests that sleep or race

- **Severity:** Medium
- **Look for:** tests using `sleep`, `Task.sleep` or `XCTestExpectation` timeouts to wait for async work, or asserting on
  state that a detached task updates later.
- **Fix:** `await` the work directly in an `async` test; inject a clock or an executor; use `confirmation` (Swift Testing)
  for callbacks; mark main-actor tests `@MainActor`.
