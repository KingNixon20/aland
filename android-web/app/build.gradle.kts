plugins {
    id("com.android.application")
}

// Keep in sync with android/app/build.gradle.kts and .github/workflows/android-web-apk.yml
// (CI appends -alpha.<run_number>).
val alandsBaseVersion = "0.9.0"

android {
    namespace = "com.alands.web"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.alands.web"
        minSdk = 26
        targetSdk = 35
        // CI overrides via -PversionName / -PversionCode.
        versionCode = (providers.gradleProperty("versionCode").orElse(
            providers.environmentVariable("ALANDS_VERSION_CODE").orElse("1")
        ).get()).toInt()
        versionName = providers.gradleProperty("versionName").orElse(
            providers.environmentVariable("ALANDS_VERSION_NAME").orElse("${alandsBaseVersion}-alpha.0")
        ).get()
    }

    buildTypes {
        release {
            // Same signing path as the server app: CI publishes assembleDebug
            // (default debug keystore). Release minify stays off for parity.
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
        debug {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
    }
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
}
