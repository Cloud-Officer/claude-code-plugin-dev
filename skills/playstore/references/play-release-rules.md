# Google Play release rules

As of **2026-12-14**. Every row cites the Google page it comes from. When a date in this file has passed, or the file is more than six months old, re-read the cited page before relying on the row and say in the report that the row was re-checked (or could not be).

## Target API level

New apps and app updates must target at least this API level to be submitted. Detect the form factor from the manifest's `<uses-feature>` entries; with none of them, the app is a phone or tablet app. Say which form factor was used.

| Form factor | Detected by | Minimum `targetSdk` for new apps and updates | Source |
| --- | --- | --- | --- |
| Phone and tablet | none of the features below | 36 (Android 16), since 31 Aug 2026; the extension ended 1 Nov 2026 | [Target API level requirements](https://developer.android.com/google/play/requirements/target-sdk) |
| Wear OS | `android.hardware.type.watch` | 35 (Android 15), since 31 Aug 2026 | [Target API level requirements](https://developer.android.com/google/play/requirements/target-sdk) |
| Android Automotive OS | `android.hardware.type.automotive` | 35 (Android 15), since 31 Aug 2026 | [Target API level requirements](https://developer.android.com/google/play/requirements/target-sdk) |
| Android TV | `android.software.leanback` | 34 (Android 14), since 31 Aug 2026 | [Target API level requirements](https://developer.android.com/google/play/requirements/target-sdk) |
| Android XR | `android.software.xr.api.openxr` or `android.software.xr.api.spatial` | 34 (Android 14), since 31 Aug 2026 | [Target API level requirements](https://developer.android.com/google/play/requirements/target-sdk) |

Existing apps below API 35 (phone and tablet) stay listed but are hidden from new users on newer Android versions; this does not block an upload, so report it as a warning only.

## Manifest

| Rule | Severity | Source |
| --- | --- | --- |
| A release build must not be debuggable: no `android:debuggable="true"` in the release manifest, and no `debuggable true` / `isDebuggable = true` in the `release` build type. Play rejects debuggable uploads. | BLOCK | [Prepare your app for release](https://developer.android.com/studio/publish/preparing) |
| Apps targeting API 31 or higher must set `android:exported` on every activity, service and receiver that has an `<intent-filter>`. | BLOCK | [Android 12 behavior changes: safer component exporting](https://developer.android.com/about/versions/12/behavior-changes-12#exported) |
| A component with `android:exported="true"` and no `android:permission` can be started by any app. The launcher activity (`MAIN` + `LAUNCHER`) is the expected exception. | WARN (security finding) | [Security risks: android:exported](https://developer.android.com/privacy-and-security/risks/android-exported) |

## Permissions that need a Play Console declaration

Each permission below needs a declaration (and for some, Google's approval) in Play Console before a release that requests it can go out. The check lists them; it never judges whether the use is allowed.

| Permission(s) | Declaration | Source |
| --- | --- | --- |
| `ACCESS_BACKGROUND_LOCATION` | Location permissions declaration | [Location permissions](https://support.google.com/googleplay/android-developer/answer/9799150) |
| `READ_SMS`, `SEND_SMS`, `RECEIVE_SMS`, `RECEIVE_MMS`, `RECEIVE_WAP_PUSH`, `WRITE_SMS`, `READ_CELL_BROADCASTS` | SMS permissions declaration form | [Use of SMS or Call Log permission groups](https://support.google.com/googleplay/android-developer/answer/10208820) |
| `READ_CALL_LOG`, `WRITE_CALL_LOG`, `PROCESS_OUTGOING_CALLS` | Call Log permissions declaration form | [Use of SMS or Call Log permission groups](https://support.google.com/googleplay/android-developer/answer/10208820) |
| `MANAGE_EXTERNAL_STORAGE` | All files access declaration | [All files access permission](https://support.google.com/googleplay/android-developer/answer/10467955) |
| `QUERY_ALL_PACKAGES` | Package visibility declaration | [Package (App) Visibility](https://support.google.com/googleplay/android-developer/answer/10158779) |
| `USE_EXACT_ALARM`, `SCHEDULE_EXACT_ALARM` | Exact alarm use (`USE_EXACT_ALARM` is restricted to alarm clock and calendar apps) | [Schedule exact alarms are denied by default](https://developer.android.com/about/versions/14/changes/schedule-exact-alarms) |
| `FOREGROUND_SERVICE_*` (any type, for example `FOREGROUND_SERVICE_LOCATION`) | Foreground service types declaration | [Foreground service and full-screen intent requirements](https://support.google.com/googleplay/android-developer/answer/13392821) |
| `USE_FULL_SCREEN_INTENT` | Full-screen intent declaration | [Foreground service and full-screen intent requirements](https://support.google.com/googleplay/android-developer/answer/13392821) |

The declaration form itself: [Permissions declaration form](https://support.google.com/googleplay/android-developer/answer/9214102).

## 16 KB memory page size

| Rule | Severity | Source |
| --- | --- | --- |
| Apps targeting Android 15 (API 35) or higher must support 16 KB pages on 64-bit devices. From 1 Feb 2027, updates that do not support them cannot be released. | BLOCK from 1 Feb 2027, WARN before | [Support 16 KB page sizes](https://developer.android.com/guide/practices/page-sizes) |
| Every `LOAD` segment of each 64-bit native library (`lib/arm64-v8a/*.so`, `lib/x86_64/*.so`) must have an alignment of at least `0x4000` (`2**14`). | as above | [Check the alignment of ELF segments](https://developer.android.com/guide/practices/page-sizes#elf-alignment) |
| An APK must pass `zipalign -v -c -P 16 4` ("Verification successful"). An AAB is zip-aligned by Play when it builds the APKs, so only the ELF check applies to it. | as above | [Check the alignment of ELF segments](https://developer.android.com/guide/practices/page-sizes#elf-alignment) |

An app with no `.so` files is Java or Kotlin only and already supports 16 KB pages.

## Store listing limits

Counted in characters (full-width and half-width count the same), per language.

| Field | Limit | Source |
| --- | --- | --- |
| App name (title) | 30 | [Store listing character limits](https://support.google.com/googleplay/android-developer/answer/9859152) |
| Short description | 80 | [Store listing character limits](https://support.google.com/googleplay/android-developer/answer/9859152) |
| Full description | 4000 | [Store listing character limits](https://support.google.com/googleplay/android-developer/answer/9859152) |

## Bad-behaviour thresholds (Play Console only)

Play measures these over 28 days, per daily active user, from Android's own data. Crashlytics cannot produce them: these numbers are read in Play Console → Android vitals, never computed from Crashlytics.

| Metric | Overall | Per phone model | Per watch model | Source |
| --- | --- | --- | --- | --- |
| User-perceived crash rate | 1.09% | 8% | 4% | [Android vitals: bad behavior thresholds](https://developer.android.com/topic/performance/vitals) |
| User-perceived ANR rate | 0.47% | 8% | 5% | [Android vitals: bad behavior thresholds](https://developer.android.com/topic/performance/vitals) |

## Staged-rollout gate thresholds

These are this skill's own values, not Google's. Print them with every verdict.

| Value | Setting |
| --- | --- |
| Minimum users per version | 1000 |
| Maximum unmatched share | 5% of a version's fatal events with no matching session |
| Test | one-sided two-proportion z-test on crashed users over users, new against previous version |
| Significance | z >= 1.645 (alpha 0.05, one-sided) |
| Minimum regression | 0.1 percentage point (0.001) of users crashed |
| New fatal issue worth a look | 10 or more crashed users on an issue never seen in the previous version |
