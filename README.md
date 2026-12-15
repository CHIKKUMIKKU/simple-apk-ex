# Snagly Browser

Android WebView browser with Snagly single-video card downloads and top-bar bulk selection built directly from your Chrome extension blueprint.

## Included Features
- **Top Browser Toolbar**: Back, Forward, URL bar, **Bulk Toggle Button** (directly on the right side of the URL bar), and native Downloads drawer.
- **In-Page Video Card Download Button**: Automatically attaches the floating Download button onto video cards and `<video>` players. Tapping Download resolves the real streams (HLS `.m3u8`, DASH `.mpd`, direct MP4/WebM, KVS, Vimeo, and offscreen card-link probing) and shows the **detected resolutions** menu.
- **Bulk Selection Mode**: Tapping **Bulk** on the top right of the URL bar injects Snagly's card checkboxes across the webpage and opens the target quality + bulk download bar.
- **Native Background Downloader & TS-to-MP4 Muxer**: Uses Android Foreground Service + OkHttp with page cookies/Referer/Origin headers, AES-128 HLS decryption, HLS/DASH muxing to playable `.mp4`, and saves directly to `Downloads/Snagly/`.
- **Focused Blueprint Scope**: Desktop extension popup, paywall/credit limits, side panel, video studio, private vault, and ad-mode redirects are omitted.

## Build APK on GitHub Actions
1. Unzip the downloaded archive into a folder and make sure **all files inside it** (`settings.gradle.kts`, `build.gradle.kts`, `app/`, and `.github/`) are pushed to your GitHub repository.
2. Open the **Actions** tab -> **Build Android APK**.
3. Download the generated **snagly-browser-debug-apk** artifact (`app-debug.apk`) and install it on your Android device.

## Build Locally with Android Studio
1. Open the extracted folder (containing `settings.gradle.kts`) in **Android Studio Ladybug** or newer.
2. Sync Gradle (AGP 8.7.3 / Gradle 8.9 / JDK 17).
3. Run **Build -> Build Bundle(s) / APK(s) -> Build APK(s)**.
