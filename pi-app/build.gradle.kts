import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "dev.pidesktop"
    compileSdk = 37

    defaultConfig {
        applicationId = "dev.pidesktop"
        minSdk = 26
        targetSdk = 28
        versionCode = 107
        versionName = "1.7.1"
    }

    // The keystore is never committed. Generate one locally:
    //   keytool -genkeypair -keystore keystore/debug.keystore -alias androiddebugkey \
    //     -storepass android -keypass android -keyalg RSA -keysize 2048 -validity 10000
    // Without it the build stays unsigned instead of failing: `validateSigningRelease`
    // aborts the task when a build type points at a signing config with no store file,
    // which is exactly the case in CI (the keystore is gitignored).
    val hasKeystore = file("keystore/debug.keystore").exists()

    signingConfigs {
        if (hasKeystore) {
            create("pi") {
                storeFile = file("keystore/debug.keystore")
                storePassword = "android"
                keyAlias = "androiddebugkey"
                keyPassword = "android"
            }
        }
    }

    buildTypes {
        getByName("debug") {
            if (hasKeystore) signingConfig = signingConfigs.getByName("pi")
        }
        getByName("release") {
            isMinifyEnabled = false
            if (hasKeystore) signingConfig = signingConfigs.getByName("pi")
        }
    }

    lint {
        // targetSdk 28 is deliberate: Android 10+ denies exec() from app-private
        // storage, which the bundled Node/Pi runtime depends on.
        disable += "ExpiredTargetSdkVersion"
    }

    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    androidResources {
        noCompress += listOf("zip")
    }
    packaging {
        jniLibs.useLegacyPackaging = true
        resources.excludes += setOf("META-INF/*.kotlin_module")
    }
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

dependencies {
    implementation(libs.shizukuApi)
    implementation(libs.shizukuProvider)
    implementation(libs.backdrop)
    implementation(libs.shapes)
    implementation(platform(libs.compose.bom))
    implementation(libs.activity.compose)
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.graphics)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
}
