plugins {
    id("com.android.application")
}

// Keep in sync with .github/workflows/android-apk.yml (CI appends -alpha.<run_number>).
val alandBaseVersion = "0.9.0"

android {
    namespace = "com.aland.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.aland.app"
        minSdk = 26
        targetSdk = 35
        // CI overrides via -PversionName / -PversionCode.
        versionCode = (providers.gradleProperty("versionCode").orElse(
            providers.environmentVariable("ALAND_VERSION_CODE").orElse("1")
        ).get()).toInt()
        versionName = providers.gradleProperty("versionName").orElse(
            providers.environmentVariable("ALAND_VERSION_NAME").orElse("${alandBaseVersion}-alpha.0")
        ).get()
    }

    buildTypes {
        release {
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
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
    implementation("androidx.constraintlayout:constraintlayout:2.2.0")
    implementation("com.google.android.material:material:1.12.0")
}
