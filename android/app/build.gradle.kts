import com.chaquo.python.ChaquopyExtension

plugins {
    id("com.android.application")
}

// Chaquopy: bundled CPython + src/main/python/android_entry.py
apply(plugin = "com.chaquo.python")

// Keep in sync with .github/workflows/android-apk.yml (CI appends -alpha.<run_number>).
val alandBaseVersion = "0.9.0"

// Repo root that contains server.py and the web UI (android/ is the Gradle project).
val alandRoot = rootProject.projectDir.parentFile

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
        ndk {
            abiFilters += listOf("arm64-v8a", "x86_64")
        }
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

    buildFeatures {
        buildConfig = true
    }

    sourceSets.getByName("main") {
        assets.srcDir(layout.buildDirectory.dir("generated/aland-bundle"))
    }
}

configure<ChaquopyExtension> {
    defaultConfig.version = "3.12"
}

// Stage server.py + web UI into assets so the app can extract a full ALand tree
// on first launch (ROOT = extracted dir). Interpreter itself comes from Chaquopy.
val stageAlandBundle = tasks.register<Copy>("stageAlandBundle") {
    from(alandRoot) {
        include("*.py")
        include("*.html")
        include("*.js")
        include("*.css")
        include("manifest.json")
        include("icons/**")
        include("docs/**")
        include("talents/**")
        include("guidance/**")
        include("vendor/**")
        exclude("__pycache__/**")
        exclude("**/*.pyc")
        exclude("**/.DS_Store")
    }
    from(layout.buildDirectory.dir("generated/aland-bundle-meta")) {
        // marker written below
    }
    into(layout.buildDirectory.dir("generated/aland-bundle"))
    includeEmptyDirs = true
}

val writeBundleMeta = tasks.register("writeBundleMeta") {
    val outDir = layout.buildDirectory.dir("generated/aland-bundle-meta")
    val versionName = providers.gradleProperty("versionName")
        .orElse(providers.environmentVariable("ALAND_VERSION_NAME"))
        .orElse(alandBaseVersion)
    inputs.property("versionName", versionName)
    outputs.dir(outDir)
    doLast {
        val dir = outDir.get().asFile
        dir.mkdirs()
        dir.resolve("bundle.version").writeText(versionName.get() + "\n")
    }
}

stageAlandBundle.configure {
    dependsOn(writeBundleMeta)
}

tasks.named("preBuild") {
    dependsOn(stageAlandBundle)
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
    implementation("androidx.constraintlayout:constraintlayout:2.2.0")
    implementation("com.google.android.material:material:1.12.0")
}
