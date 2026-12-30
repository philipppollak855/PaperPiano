# Keep JNI methods called by libpaperpiano_audio.so
-keep class com.example.paperpiano.audio.NativeAudioEngine {
    native <methods>;
}
-keep class org.opencv.** { *; }
-keep class com.google.mediapipe.** { *; }
