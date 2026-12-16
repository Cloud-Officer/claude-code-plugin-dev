# SwiftUI rules

Rules for modern SwiftUI APIs, view structure and rendering performance, used by `code-review-deep`, `review-design`,
`work-issue` and `write-tests`. Cite a finding by its rule number (`SUI-04`). Each rule gives what to look for, the
default severity, and the fix. Apply an API rule only when the app's deployment target has the replacement; when it does
not, report nothing. Accessibility and localization are reviewed elsewhere and are not repeated here.

Further reading, not copied here: [SwiftUI Agent Skill](https://github.com/twostraws/SwiftUI-Agent-Skill) and Apple's
[SwiftUI documentation](https://developer.apple.com/documentation/swiftui).

## Deprecated or replaced APIs

### SUI-01 `NavigationView`

- **Severity:** Medium
- **Look for:** `NavigationView`, `NavigationLink(destination:isActive:)` or `NavigationLink(isActive:)`.
- **Fix:** `NavigationStack` with `navigationDestination(for:)` and a path, or `NavigationSplitView` for sidebars.

### SUI-02 Old modifier forms

- **Severity:** Low
- **Look for:** `foregroundColor(_:)`, `cornerRadius(_:)`, `onChange(of:perform:)`, `.navigationBarTitle`,
  `.navigationBarItems`, `.accentColor`, `.edgesIgnoringSafeArea`, `.actionSheet`, `.alert(isPresented:content:)` with
  `Alert`, `.animation(_:)` with no value.
- **Fix:** `foregroundStyle`, `clipShape(.rect(cornerRadius:))`, `onChange(of:initial:_:)`, `navigationTitle`,
  `toolbar`, `tint`, `ignoresSafeArea`, `confirmationDialog`, `alert(_:isPresented:actions:message:)`,
  `animation(_:value:)`.

### SUI-03 `ObservableObject` where `@Observable` fits

- **Severity:** Low
- **Look for:** new `ObservableObject` / `@Published` types, `@StateObject`, `@ObservedObject` or `@EnvironmentObject` in an
  app whose deployment target supports the Observation framework.
- **Fix:** `@Observable` class, owned with `@State`, passed as a plain property or `@Bindable`, shared with
  `.environment(_:)`.

### SUI-04 `GeometryReader` for simple sizing

- **Severity:** Low
- **Look for:** `GeometryReader` used only to read a size, center content or make a view fill its parent.
- **Fix:** `containerRelativeFrame`, `frame(maxWidth: .infinity)`, `onGeometryChange` or a custom `Layout`.

## State and data flow

### SUI-05 `@State` that is not private or is set from outside

- **Severity:** Medium
- **Look for:** `@State` / `@StateObject` declared non-private, or initialised from an init parameter and then expected to
  follow that parameter.
- **Fix:** make it `private`; when the parent owns the value, take a `@Binding` or a plain `let` instead.

### SUI-06 Work in a view initialiser or `body`

- **Severity:** Medium
- **Look for:** network calls, decoding, sorting or filtering large collections, `DateFormatter` / `NumberFormatter`
  creation, or `Task {}` inside `init` or `body`.
- **Fix:** move it to `.task`, the model, or a cached static formatter; compute derived collections once when the source
  changes.

### SUI-07 Model created in `body` or passed to `@State` every render

- **Severity:** High
- **Look for:** `@StateObject var model = Model(id: id)` style initialisers that depend on a changing input, or a reference
  model created inside `body`.
- **Fix:** create the model once in the owner, or reload in `.task(id:)` when the input changes.

## View structure and performance

### SUI-08 Large `body` and `AnyView`

- **Severity:** Low
- **Look for:** a `body` well over a screen of code, deeply nested conditionals, or `AnyView` used to return different
  types.
- **Fix:** split into small `View` structs (not computed properties returning `some View`); use `@ViewBuilder` and
  `Group` instead of `AnyView`.

### SUI-09 Unstable identity in lists

- **Severity:** Medium
- **Look for:** `ForEach(array.indices, id: \.self)`, `id: \.self` on non-unique values, or `UUID()` created inside the
  view or the identifiable value's computed `id`.
- **Fix:** identify rows by a stable model `id`; use `enumerated()` only with a stable id alongside the offset.

### SUI-10 Eager stacks for long content

- **Severity:** Medium
- **Look for:** `ScrollView { VStack { ForEach(...) } }` over a collection that can grow past a screen or two.
- **Fix:** `LazyVStack` / `LazyHStack` / `LazyVGrid`, or `List`.

### SUI-11 Wide invalidation

- **Severity:** Low
- **Look for:** one large observable model read by many views so a change to one property redraws the whole screen, or a
  closure property on a view that breaks equality.
- **Fix:** split the model or pass the narrow values each subview needs; keep frequently changing values in the smallest
  view that shows them.

### SUI-12 Images decoded on the main thread

- **Severity:** Medium
- **Look for:** `UIImage(data:)` / `UIImage(contentsOfFile:)` on large images inside `body`, or full-size images shown in
  small frames without downsampling.
- **Fix:** decode and downsample off the main actor (or use `AsyncImage` / the app's image loader) and cache the result.

## Navigation and presentation

### SUI-13 Navigation state scattered in Booleans

- **Severity:** Low
- **Look for:** several `@State var showX = false` flags driving sheets or links on one screen, where two can be true at
  once.
- **Fix:** one optional enum or item for `sheet(item:)` / `navigationDestination(item:)`, or a typed `NavigationPath`.

### SUI-14 Hard-coded layout values

- **Severity:** Low
- **Look for:** fixed `frame(width:height:)` on text containers, hard-coded font sizes instead of text styles, or
  `UIScreen.main.bounds`.
- **Fix:** text styles (`.font(.body)`), `@ScaledMetric`, flexible frames, and the container's size.

## Previews and tests

### SUI-15 Previews that hit real services

- **Severity:** Low
- **Look for:** `#Preview` or `PreviewProvider` that builds a model with live network, database or analytics clients.
- **Fix:** inject preview or in-memory dependencies so previews are fast and offline.

### SUI-16 Logic only reachable through the view

- **Severity:** Low
- **Look for:** formatting, validation or state transitions written inside `body` or button actions, with no unit test
  possible without rendering.
- **Fix:** move the logic into the model or a pure function and test it there; keep views declarative.
