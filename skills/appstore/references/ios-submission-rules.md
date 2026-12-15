# iOS submission rules

Checked on: 2026-12-14

Apple changes these rules every year. Each section cites the Apple page it was read from. When this file's `Checked on`
date is more than 6 months old, say the rules may be out of date and give the pages below to re-check.

## Required-reason APIs

Source: [Describing use of required reason API](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api)
and [NSPrivacyAccessedAPIType](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitype).

Since May 1, 2024, App Store Connect rejects uploads whose code uses one of these APIs without a declared reason. The
app's `PrivacyInfo.xcprivacy` covers the app's own code only: each framework or dynamic library that uses one needs its
own manifest.

Each entry of `NSPrivacyAccessedAPITypes` holds `NSPrivacyAccessedAPIType` (the category) and
`NSPrivacyAccessedAPITypeReasons` (one or more codes listed for that category). A code listed under another category
is invalid. A code marked **SDK only** may be declared only by a third-party SDK, never by an app.

### File timestamp: `NSPrivacyAccessedAPICategoryFileTimestamp`

APIs: `creationDate`, `modificationDate`, `fileModificationDate`, `creationDateKey`, `contentModificationDateKey`,
`getattrlist`, `getattrlistbulk`, `fgetattrlist`, `getattrlistat`, `stat`, `fstat`, `fstatat`, `lstat`.

| Code | Allowed use |
| --- | --- |
| `DDA9.1` | Show file timestamps to the person using the device; nothing derived leaves the device. |
| `C617.1` | Timestamps, size or metadata of files in the app, app group or CloudKit container. |
| `3B52.1` | Timestamps, size or metadata of files or folders the user granted access to (for example a document picker). |
| `0A2A.1` | **SDK only.** A wrapper the app calls; the SDK uses nothing for itself. |

### System boot time: `NSPrivacyAccessedAPICategorySystemBootTime`

APIs: `systemUptime`, `mach_absolute_time()`.

| Code | Allowed use |
| --- | --- |
| `35F9.1` | Measure time elapsed between events in the app, or run timers. Only elapsed times may leave the device. |
| `8FFB.1` | Compute absolute timestamps of events in the app (for example `UIKit` or `AVFAudio` events). |
| `3D61.1` | Include boot time in an optional bug report the person chooses to send, shown to them in the report. |

### Disk space: `NSPrivacyAccessedAPICategoryDiskSpace`

APIs: `volumeAvailableCapacityKey`, `volumeAvailableCapacityForImportantUsageKey`,
`volumeAvailableCapacityForOpportunisticUsageKey`, `volumeTotalCapacityKey`, `systemFreeSize`, `systemSize`, `statfs`,
`statvfs`, `fstatfs`, `fstatvfs`, `getattrlist`, `fgetattrlist`, `getattrlistat`.

| Code | Allowed use |
| --- | --- |
| `85F4.1` | Show disk space to the person using the device. |
| `E174.1` | Check there is room to write files, or free files when space is low, with a visible change in behaviour. |
| `7D9E.1` | Include disk space in an optional bug report the person chooses to send. |
| `B728.1` | Health research app warning participants that low disk space affects data collection. |

### Active keyboards: `NSPrivacyAccessedAPICategoryActiveKeyboards`

API: `activeInputModes`.

| Code | Allowed use |
| --- | --- |
| `3EC4.1` | Custom keyboard app whose main purpose is a systemwide keyboard. |
| `54BD.1` | Show the right customized UI for the active keyboard; the app has text fields and behaves visibly differently. |

### User defaults: `NSPrivacyAccessedAPICategoryUserDefaults`

API: `UserDefaults` (also `NSUserDefaults`, `@AppStorage`, `CFPreferences*`).

| Code | Allowed use |
| --- | --- |
| `CA92.1` | Read and write data only the app itself can access. |
| `1C8F.1` | Read and write data shared only with members of the app's own App Group. |
| `C56D.1` | **SDK only.** A wrapper the app calls; the SDK uses nothing for itself. |
| `AC6B.1` | Read `com.apple.configuration.managed` or write `com.apple.feedback.managed` for MDM. |

## Third-party SDKs that must ship their own manifest

Source: [Third-party SDK requirements](https://developer.apple.com/support/third-party-SDK-requirements/).

A new app, or an update that adds one of these SDKs, must include the SDK's own privacy manifest, and a signature when
the SDK is a binary dependency. Any version counts, and so does any SDK that repackages one of them.

Abseil, AFNetworking, Alamofire, AppAuth, BoringSSL / openssl_grpc, Capacitor, Charts, connectivity_plus, Cordova,
device_info_plus, DKImagePickerController, DKPhotoGallery, FBAEMKit, FBLPromises, FBSDKCoreKit, FBSDKCoreKit_Basics,
FBSDKLoginKit, FBSDKShareKit, file_picker, FirebaseABTesting, FirebaseAuth, FirebaseCore, FirebaseCoreDiagnostics,
FirebaseCoreExtension, FirebaseCoreInternal, FirebaseCrashlytics, FirebaseDynamicLinks, FirebaseFirestore,
FirebaseInstallations, FirebaseMessaging, FirebaseRemoteConfig, Flutter, flutter_inappwebview,
flutter_local_notifications, fluttertoast, FMDB, geolocator_apple, GoogleDataTransport, GoogleSignIn,
GoogleToolboxForMac, GoogleUtilities, grpcpp, GTMAppAuth, GTMSessionFetcher, hermes, image_picker_ios,
IQKeyboardManager, IQKeyboardManagerSwift, Kingfisher, leveldb, Lottie, MBProgressHUD, nanopb, OneSignal,
OneSignalCore, OneSignalExtension, OneSignalOutcomes, OpenSSL, OrderedSet, package_info, package_info_plus,
path_provider, path_provider_ios, Promises, Protobuf, Reachability, RealmSwift, RxCocoa, RxRelay, RxSwift, SDWebImage,
share_plus, shared_preferences_ios, SnapKit, sqflite, Starscream, SVProgressHUD, SwiftyGif, SwiftyJSON, Toast,
UnityFramework, url_launcher, url_launcher_ios, video_player_avfoundation, wakelock, webview_flutter_wkwebview.

## Purpose strings

Source: [Protected resources](https://developer.apple.com/documentation/bundleresources/protected-resources).

The app crashes or is rejected when it asks for one of these resources without the matching key. A key can live in
`Info.plist` or, in projects with a generated Info.plist, in the `INFOPLIST_KEY_<key>` build setting.

| Framework or API used | Required key |
| --- | --- |
| `AVCaptureDevice` video, `UIImagePickerController` camera, `VNDocumentCameraViewController` | `NSCameraUsageDescription` |
| `AVCaptureDevice` audio, `AVAudioRecorder`, `AVAudioSession` record | `NSMicrophoneUsageDescription` |
| `PHPhotoLibrary` read, `PHAsset` fetch | `NSPhotoLibraryUsageDescription` |
| `PHPhotoLibrary` add-only, `UIImageWriteToSavedPhotosAlbum` | `NSPhotoLibraryAddUsageDescription` |
| `CLLocationManager` `requestWhenInUseAuthorization` | `NSLocationWhenInUseUsageDescription` |
| `CLLocationManager` `requestAlwaysAuthorization` | `NSLocationAlwaysAndWhenInUseUsageDescription` and `NSLocationWhenInUseUsageDescription` |
| `CNContactStore` | `NSContactsUsageDescription` |
| `EKEventStore` calendars | `NSCalendarsFullAccessUsageDescription` or `NSCalendarsWriteOnlyAccessUsageDescription` |
| `EKEventStore` reminders | `NSRemindersFullAccessUsageDescription` |
| `CBCentralManager`, `CBPeripheralManager` | `NSBluetoothAlwaysUsageDescription` |
| `LAContext` with Face ID | `NSFaceIDUsageDescription` |
| `HKHealthStore` read / write | `NSHealthShareUsageDescription` / `NSHealthUpdateUsageDescription` |
| `CMMotionActivityManager`, `CMPedometer` | `NSMotionUsageDescription` |
| `SFSpeechRecognizer` | `NSSpeechRecognitionUsageDescription` |
| `MPMediaLibrary`, `MusicKit` library access | `NSAppleMusicUsageDescription` |
| `HMHomeManager` | `NSHomeKitUsageDescription` |
| `NFCReaderSession` and subclasses | `NFCReaderUsageDescription` |
| `INPreferences.requestSiriAuthorization` | `NSSiriUsageDescription` |
| Bonjour, `NWBrowser`, local-network sockets | `NSLocalNetworkUsageDescription` |
| `NISession` | `NSNearbyInteractionUsageDescription` |
| `ATTrackingManager.requestTrackingAuthorization` | `NSUserTrackingUsageDescription` |

## Tracking

Source: [NSPrivacyTracking](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacytracking)
and [NSPrivacyTrackingDomains](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacytrackingdomains).

- `NSPrivacyTracking` is `true` when the app or SDK uses data for tracking as App Tracking Transparency defines it.
- When it is `true`, `NSPrivacyTrackingDomains` lists the tracking domains. Without the user's ATT permission, requests
  to those domains fail.
- An app that calls `ATTrackingManager.requestTrackingAuthorization` needs `NSUserTrackingUsageDescription`, and asking
  for tracking permission while declaring `NSPrivacyTracking` `false` is inconsistent.

## Upload SDK minimum

Source: [Upcoming requirements](https://developer.apple.com/news/upcoming-requirements/).

Since April 28, 2026, apps uploaded to App Store Connect must be built with Xcode 26 or later using the iOS 26, iPadOS
26, tvOS 26, visionOS 26 or watchOS 26 SDK. In build settings this is `XCODE_VERSION_ACTUAL` of `2600` or more and an
`SDK_VERSION` of `26.0` or more.

## Listing limits

Source: [Platform version information](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information)
and [App information](https://developer.apple.com/help/app-store-connect/reference/app-information/app-information).

Limits apply to each localization separately.

| Field | Limit | Unit |
| --- | --- | --- |
| Name | 30 | characters (at least 2) |
| Subtitle | 30 | characters |
| Keywords | 100 | bytes (UTF-8) |
| Promotional text | 170 | characters |
| Description | 4000 | characters |

Keywords are comma-separated, and each keyword should be longer than two characters. Apple already indexes the app name
and company name, so repeating them wastes keyword space. House rules on top of Apple's: no space after a comma (it
costs a byte) and no word repeated from the name or subtitle.
