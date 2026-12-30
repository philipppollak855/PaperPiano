plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.example.paperpiano"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.example.paperpiano"
        minSdk = 28
        targetSdk = 36
        val appVersionCode = (project.findProperty("appVersionCode") as String?)?.toIntOrNull() ?: 1
        val appVersionName = (project.findProperty("appVersionName") as String?) ?: "1.0.0"
        val githubRepo = (project.findProperty("githubRepo") as String?) ?: ""
        versionCode = appVersionCode
        versionName = appVersionName
        buildConfigField("String", "GITHUB_REPO", "\"$githubRepo\"")

        ndk {
            abiFilters += "arm64-v8a"
        }

        externalNativeBuild {
            cmake {
                arguments += listOf(
                    "-DANDROID_STL=c++_shared",
                    "-DCMAKE_BUILD_TYPE=Release"
                )
                cppFlags += listOf("-std=c++17", "-O3", "-fno-exceptions")
            }
        }
    }

    signingConfigs {
        getByName("debug") {
            val fixedKeystore = file("paperpiano-debug.p12")
            if (fixedKeystore.exists()) {
                storeFile = fixedKeystore
                storePassword = "android"
                keyAlias = "paperpianodebug"
                keyPassword = "android"
                storeType = "PKCS12"
            }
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
            isDebuggable = true
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        prefab = true
        buildConfig = true
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
        jniLibs {
            useLegacyPackaging = false
        }
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2025.12.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.9.0")

    // CameraX 1.6.2 (SessionConfig, Feature Group 60 FPS, Android-17 crash fix)
    val cameraxVersion = "1.6.2"
    implementation("androidx.camera:camera-core:$cameraxVersion")
    implementation("androidx.camera:camera-camera2:$cameraxVersion")
    implementation("androidx.camera:camera-lifecycle:$cameraxVersion")
    implementation("androidx.camera:camera-view:$cameraxVersion")
    implementation("androidx.camera:camera-compose:$cameraxVersion")

    // OpenCV 4.10.0 from Maven Central (Apache 2.0, includes org.opencv.objdetect.ArucoDetector)
    implementation("org.opencv:opencv:4.10.0")

    // MediaPipe Tasks Vision 1.5.0 (HandLandmarker LIVE_STREAM)
    implementation("com.google.mediapipe:tasks-vision:1.5.0")

    // Google Oboe 1.11.2 (Prefab C++ low-latency audio)
    implementation("com.google.oboe:oboe:1.11.2")
}
